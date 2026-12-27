import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

/**
 * On Linux and Windows, Electron downloads a spelling dictionary from Google for every session
 * that has a spelling language, also with `spellcheck: false` on the window. main.ts empties the
 * list for each session as it is made, which covers every window, whatever session it uses.
 * This checks that main.ts still does that, and that nothing sets a language later.
 */

const parse = (file: string, source: string) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
const isEmptyList = (e?: ts.Expression) => !!e && ts.isArrayLiteralExpression(e) && e.elements.length === 0;

/** True when the file itself, not a function in it, empties the list for each new session. */
function emptiesEverySession(src: ts.SourceFile): boolean {
    return src.statements.some((st) => {
        if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) return false;
        const { expression: on, arguments: [event, handler] } = st.expression;
        if (on.getText() !== 'app.on' || !event || !ts.isStringLiteral(event) || event.text !== 'session-created') return false;
        if (!handler || !ts.isArrowFunction(handler) || !ts.isCallExpression(handler.body)) return false;
        const session = handler.parameters[0]?.name.getText();
        return handler.body.expression.getText() === `${session}.setSpellCheckerLanguages` && isEmptyList(handler.body.arguments[0]);
    });
}

/** Lines that could bring the download back. */
function turnsOn(src: ts.SourceFile): string[] {
    const found: string[] = [];
    const visit = (n: ts.Node) => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
            const name = n.expression.name.text;
            const arg = n.arguments[0];
            if ((name === 'setSpellCheckerLanguages' && !isEmptyList(arg)) || (name === 'setSpellCheckerEnabled' && arg?.kind !== ts.SyntaxKind.FalseKeyword))
                found.push(`${src.fileName}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
        }
        ts.forEachChild(n, visit);
    };
    visit(src);
    return found;
}

function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'tests' ? [] : sources(p);
        return /\.(ts|js|mjs|cjs)$/.test(e.name) ? [p] : [];
    });
}

test('no session has a spelling language, so none downloads a dictionary', () => {
    const files = sources('electron').map((f) => parse(f, fs.readFileSync(f, 'utf8')));
    const main = files.find((f) => f.fileName === 'electron/main.ts'); // TypeScript writes / on Windows too
    assert.ok(main && emptiesEverySession(main), 'main.ts empties the list for every new session');
    assert.deepEqual(files.flatMap(turnsOn), []);
});

test('the check notices what would bring the download back', () => {
    const good = "app.on('session-created', (s) => s.setSpellCheckerLanguages([]));";
    assert.ok(emptiesEverySession(parse('x.ts', good)));
    for (const s of [
        '',
        `// ${good}`,
        `function later() { ${good} }`,
        "app.on('session-created', (s) => s.setSpellCheckerEnabled(false));",
        "app.on('session-created', (s) => s.setSpellCheckerLanguages(['en-US']));",
        'session.defaultSession.setSpellCheckerLanguages([]);',
        'new BrowserWindow({ webPreferences: { spellcheck: false } });',
    ]) assert.ok(!emptiesEverySession(parse('x.ts', s)), s);

    assert.deepEqual(turnsOn(parse('x.ts', `${good} s.setSpellCheckerEnabled(false);`)), []);
    for (const s of ["s.setSpellCheckerLanguages(['de'])", 's.setSpellCheckerLanguages(list)', 's.setSpellCheckerEnabled(true)'])
        assert.deepEqual(turnsOn(parse('x.ts', s)), ['x.ts:1'], s);
});
