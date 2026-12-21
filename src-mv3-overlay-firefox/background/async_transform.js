function transformToAsync(code) {
    let transformed = code;
    let changed = true;
    let iterations = 0;

    // Helper: walk AST nodes keeping track of parent and closest enclosing function
    function walk(node, visitor, parent = null, currentFunc = null) {
        if (!node || typeof node !== "object") return;

        const isFunc =
            node.type === "FunctionDeclaration" ||
            node.type === "FunctionExpression" ||
            node.type === "ArrowFunctionExpression";

        // If this node is a function, it becomes the enclosing function for its children
        const enclosing = isFunc ? node : currentFunc;

        visitor(node, parent, currentFunc);

        for (const key of Object.keys(node)) {
            if (key === "parent") continue;
            const child = node[key];
            if (Array.isArray(child)) {
                for (const c of child) walk(c, visitor, node, enclosing);
            } else if (child && typeof child === "object" && child.type) {
                walk(child, visitor, node, enclosing);
            }
        }
    }

    function containsXhrNew(node) {
        if (!node || typeof node !== "object") return false;
        if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression" || node.type === "FunctionDeclaration") return false;
        if (node.type === "NewExpression" && node.callee) {
            if (node.callee.type === "Identifier" && node.callee.name === "XMLHttpRequest") return true;
            if (node.callee.type === "MemberExpression" && node.callee.property?.name === "XMLHttpRequest") return true;
        }
        for (const key of Object.keys(node)) {
            if (key === "parent" || key === "start" || key === "end") continue;
            const child = node[key];
            if (Array.isArray(child)) {
                for (const c of child) if (containsXhrNew(c)) return true;
            } else if (child && typeof child === "object" && child.type) {
                if (containsXhrNew(child)) return true;
            }
        }
        return false;
    }

    function collectPatternNames(pattern, out) {
        if (!pattern || typeof pattern !== "object") return;
        if (pattern.type === "Identifier") {
            out.push(pattern.name);
        } else if (pattern.type === "AssignmentPattern") {
            collectPatternNames(pattern.left, out);
        } else if (pattern.type === "RestElement") {
            collectPatternNames(pattern.argument, out);
        } else if (pattern.type === "ArrayPattern") {
            for (const el of pattern.elements || []) collectPatternNames(el, out);
        } else if (pattern.type === "ObjectPattern") {
            for (const prop of pattern.properties || []) collectPatternNames(prop.value || prop.argument, out);
        }
    }

    while (changed && iterations++ < 20) {
        changed = false;

        // 1. Parse AST with Acorn
        let ast = acorn.parse(transformed, {
            ecmaVersion: "latest",
            sourceType: "module",
            allowAwaitOutsideFunction: true,
            allowReturnOutsideFunction: true,
            ranges: true
        });

        // Build lexical scopes for XHR receiver and async-helper resolution.
        const nodeScope = new Map();
        const rootScope = { parent: null, decls: new Map(), isFunction: true };
        const newScope = (parent, isFunction) => ({ parent, decls: new Map(), isFunction: !!isFunction });
        const funcScope = (scope) => {
            let s = scope;
            while (s && !s.isFunction) s = s.parent;
            return s || rootScope;
        };
        const declare = (scope, name, isAsync, isXhr) => {
            if (!scope || !name) return;
            scope.decls.set(name, { async: !!isAsync, xhr: !!isXhr });
        };
        const buildScopes = (node, scope, parent) => {
            if (!node || typeof node !== "object" || !node.type) return;
            nodeScope.set(node, scope);
            let inner = scope;
            const isFunc =
                node.type === "FunctionDeclaration" ||
                node.type === "FunctionExpression" ||
                node.type === "ArrowFunctionExpression";
            if (isFunc) {
                if (node.type === "FunctionDeclaration" && node.id?.name) {
                    declare(funcScope(scope), node.id.name, node.async, false);
                }
                const fnScope = newScope(scope, true);
                if (node.type === "FunctionExpression" && node.id?.name) {
                    declare(fnScope, node.id.name, node.async, false);
                }
                for (const param of node.params || []) {
                    const names = [];
                    collectPatternNames(param, names);
                    for (const name of names) declare(fnScope, name, false, false);
                }
                inner = fnScope;
            } else if (node.type === "BlockStatement" || node.type === "CatchClause" ||
                node.type === "ForStatement" || node.type === "ForInStatement" ||
                node.type === "ForOfStatement" || node.type === "SwitchStatement") {
                const blockScope = newScope(scope, false);
                if (node.type === "CatchClause" && node.param) {
                    const names = [];
                    collectPatternNames(node.param, names);
                    for (const name of names) declare(blockScope, name, false, false);
                }
                inner = blockScope;
            } else if (node.type === "VariableDeclarator" && node.id?.type === "Identifier") {
                const kind = parent?.type === "VariableDeclaration" ? parent.kind : "var";
                const target = kind === "var" ? funcScope(scope) : scope;
                const init = node.init;
                const isAsync = !!(init && (init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression") && init.async);
                declare(target, node.id.name, isAsync, !!init && containsXhrNew(init));
            } else if (node.type === "AssignmentExpression" && node.left?.type === "Identifier" &&
                node.right && containsXhrNew(node.right)) {
                declare(funcScope(scope), node.left.name, false, true);
            } else if (node.type === "ClassDeclaration" && node.id?.name) {
                declare(scope, node.id.name, false, false);
            }
            for (const key of Object.keys(node)) {
                if (key === "parent" || key === "start" || key === "end") continue;
                const child = node[key];
                if (Array.isArray(child)) {
                    for (const c of child) if (c && typeof c === "object" && c.type) buildScopes(c, inner, node);
                } else if (child && typeof child === "object" && child.type) {
                    buildScopes(child, inner, node);
                }
            }
        };
        buildScopes(ast, rootScope, null);
        const lookupBinding = (node, name) => {
            let scope = nodeScope.get(node);
            while (scope) {
                const binding = scope.decls.get(name);
                if (binding) return binding;
                scope = scope.parent;
            }
            return null;
        };

        // Collect string edits: [{ start, end, replacement }]
        const edits = [];
        const funcsToMakeAsync = new Set();

        // Helper: when introducing an `await`, ensure the enclosing function is made async in this same pass
        function makeEnclosingAsync(enclosingFunc) {
            if (enclosingFunc && !enclosingFunc.async && !funcsToMakeAsync.has(enclosingFunc)) {
                funcsToMakeAsync.add(enclosingFunc);

                // Insert `async ` before the function
                edits.push({
                    start: enclosingFunc.start,
                    end: enclosingFunc.start,
                    replacement: "async "
                });
            }
        }

        // 2. Walk AST to find targets
        walk(ast, (node, parent, enclosingFunc) => {
            // A. Convert XHR `.send(...)` to `(await xhr.send(...))`.
            if (
                node.type === "CallExpression" &&
                node.callee.type === "MemberExpression" &&
                node.callee.property.name === "send" &&
                node.callee.object.type === "Identifier" &&
                parent?.type !== "AwaitExpression"
            ) {
                const binding = lookupBinding(node, node.callee.object.name);
                if (!binding || !binding.xhr) return;
                edits.push({
                    start: node.start,
                    end: node.end,
                    replacement: `await ${transformed.slice(node.start, node.end)}`
                });
                makeEnclosingAsync(enclosingFunc);
                return;
            }

            // B. Convert .map() and .forEach() with async callbacks to (await .mapAsync()) / (await .forEachAsync())
            if (
                node.type === "CallExpression" &&
                node.callee.type === "MemberExpression" &&
                ["map", "forEach"].includes(node.callee.property.name)
            ) {
                const arg = node.arguments[0];
                const isAsyncCallback =
                    (arg && (arg.type === "ArrowFunctionExpression" || arg.type === "FunctionExpression") && (arg.async || funcsToMakeAsync.has(arg))) ||
                    (arg && arg.type === "Identifier" && !!lookupBinding(node, arg.name)?.async);

                if (isAsyncCallback) {
                    const method = node.callee.property.name;
                    const methodStart = node.callee.property.start;
                    const methodEnd = node.callee.property.end;

                    const newCall = transformed.slice(node.start, methodStart) +
                                    `${method}Async` +
                                    transformed.slice(methodEnd, node.end);

                    if (parent?.type !== "AwaitExpression") {
                        edits.push({
                            start: node.start,
                            end: node.end,
                            replacement: `(await ${newCall})`
                        });
                        makeEnclosingAsync(enclosingFunc);
                    }
                    return;
                }
            }

            // C. Convert calls to locally-known async functions to `(await func(...))`
            if (
                node.type === "CallExpression" &&
                node.callee.type === "Identifier" &&
                parent?.type !== "AwaitExpression"
            ) {
                if (!lookupBinding(node, node.callee.name)?.async) return;
                edits.push({
                    start: node.start,
                    end: node.end,
                    replacement: `(await ${transformed.slice(node.start, node.end)})`
                });
                makeEnclosingAsync(enclosingFunc);
                return;
            }
        });

        // 3. Apply edits from back-to-front so offsets don't shift
        if (edits.length > 0) {
            edits.sort((a, b) => b.start - a.start);
            // Deduplicate overlapping edits if any
            let lastStart = Infinity;
            for (const edit of edits) {
                if (edit.end <= lastStart) {
                    transformed = transformed.slice(0, edit.start) + edit.replacement + transformed.slice(edit.end);
                    lastStart = edit.start;
                    changed = true;
                }
            }
        }
    }

    return transformed;
}
