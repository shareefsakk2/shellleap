import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Promises we once made on the site and had to take back. A command an agent runs can print a
 * secret, Read only can be got around, and the activity log can have gaps, so no page may say
 * otherwise. CHANGELOG.md and RELEASE_NOTES.md are not read: they explain the old mistakes.
 */
const KEYS = "(?:(?:the|your|their|any|a|its|saved|ssh|server)\\s+)*(?:passwords?|keys?|credentials|logins?)\\b";
const FORBIDDEN: [RegExp, string][] = [
    [/never changes anything/i, 'Read only is a safeguard, not a guarantee'],
    [new RegExp(`without (?:ever )?(?:(?:being (?:given|handed|shown)|receiving|getting|seeing|holding|having|(?:giving|handing|showing) (?:it|them|agents|the agent)|handing over) |(?=(?:your|their) ))${KEYS}`, 'i'), 'a command an agent runs can print a secret'],
    [new RegExp(`(?<!ShellLeap )(?:never|(?:does|do|is|are|wo)n't) (?:ever )?(?:sees?|gets?|receives?|holds?|given|handed|shown) ${KEYS}`, 'i'), 'a command an agent runs can print a secret'],
    [/agents without (?:your )?keys/i, 'a command an agent runs can print a secret'],
    [/no tool returns (?:them|(?:a |any |your )?saved)/i, 'say that no tool reads them out of the vault'],
    [/every (?:agent )?action (?:goes|is|gets)\b/i, 'the activity log can have gaps'],
    [/exactly what will happen/i, 'the window shows the command, not everything it does'],
    [/AppImage (?:works|runs|starts) on (?:every|any|all)\b/i, 'it does not start on Ubuntu 24.04 or later'],
    [/(?:every|each) save (?:always|is always)\b/i, 'saves after closing the tab are not uploaded'],
];

/** The same promises as the app words them, in its windows and in the tool texts agents read. */
const FORBIDDEN_IN_APP: [RegExp, string][] = [
    [/agent never sees/i, 'a command an agent runs can print a secret'],
    [/(?:passwords?|keys?) (?:and (?:passwords?|keys?) )?(?:are|is) never sent/i, 'output can hold secrets ShellLeap does not recognise'],
    [/nothing leaves this computer/i, 'a local model program can offer online models'],
    [/nothing is downloaded without you/i, 'the update check itself downloads release information'],
    [/nothing identifies you/i, 'GitHub sees the address a check comes from'],
    [/every (?:model )?request (?:is checked|and agent action)|records every request/i, 'the redactor can miss a secret and the activity log can have gaps'],
    [/never (?:goes )?to AI\b/i, 'only secrets ShellLeap recognises are hidden later'],
    [/(?:^|; )secrets (?:in(?:side)? \w+(?: \w+)? )?(?:are replaced|come back)/i, 'say that these are the secrets ShellLeap recognises'],
    [/asks the person first\.?$/i, 'not with full control'],
    [/^every change (?!on this\b)[^.]*opens a window in ShellLeap/i, 'not with full control'],
];

/** Text as a visitor, search engine or link preview reads it: attributes stay, inline tags go. */
function sentences(raw: string): string[] {
    const text = raw
        .replace(/<\/?(?:a|b|code|em|i|kbd|span|strong)\b[^>]*>/gi, '')
        .replace(/\]\([^)]*\)/g, ']')
        .replace(/[*`[\]]/g, '')
        .replace(/&rsquo;|&#39;|[’‘]/g, "'")
        .replace(/\s+/g, ' ');
    return text.split(/(?<=[.!?])\s|[<>|]/);
}

/** Advice on what not to write, and notes about an old mistake, may quote it. */
const honest = /\b(?:don't (?:write|say|claim)|used to say|said|was (?:wrong|false|too strong)|is (?:wrong|false|not true))\b/i;

export const problems = (raw: string, rules = FORBIDDEN) =>
    sentences(raw).flatMap((s) => (honest.test(s) ? [] : rules.filter(([re]) => re.test(s)).map(([, why]) => `"${s.trim()}" (${why})`)));

/** Texts in the app's code: comments go, and a quote ends a sentence like a full stop does. */
const appProblems = (code: string) =>
    code
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|\s)\/\/.*$/gm, '$1')
        .replace(/\\n/g, '. ')
        .split(/(?<![A-Za-z])['"`]|['"`](?![A-Za-z])/)
        .flatMap((s) => problems(s, [...FORBIDDEN, ...FORBIDDEN_IN_APP]));

function files(dir: string, ext: RegExp): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) return [];
        const p = path.join(dir, e.name);
        return e.isDirectory() ? files(p, ext) : ext.test(e.name) ? [p] : [];
    });
}

test('the site, docs and README make no promise we had to take back', () => {
    const all = ['README.md', 'MARKETING.md', 'package.json', 'docs/astro.config.mjs', ...files('docs/src/content', /\.mdx?$/), ...files('landing-page', /\.(?:html|txt|xml)$/)];
    assert.ok(all.length > 30, 'the site files were found');
    const found = all.flatMap((f) => problems(fs.readFileSync(f, 'utf8')).map((p) => `${f}: ${p}`));
    assert.deepEqual(found, []);
});

test('the app and the tool texts agents read make no such promise either', () => {
    const all = [...files('src', /\.tsx?$/), ...files('electron', /\.ts$/).filter((f) => !f.startsWith(path.join('electron', 'tests')))];
    assert.ok(all.length > 80, 'the app files were found');
    const found = all.flatMap((f) => appProblems(fs.readFileSync(f, 'utf8')).map((p) => `${f}: ${p}`));
    assert.deepEqual(found, []);
});

test('old app texts are recognised, and honest ones are not', () => {
    for (const s of [
        '<p>What you type goes to the server only; the agent never sees it.</p>',
        "hint: 'Ollama, LM Studio or llama.cpp. Nothing leaves this computer.'",
        "description: 'Copy a file to a host. Asks the person first.',",
        "'Recent output of a tab. Secrets come back as [REDACTED].'",
        "'Reading needs no approval. Every change (run_command, write_file) opens a window in ShellLeap showing it.'",
        'description="Every model request and agent action, encrypted."',
    ])
        assert.equal(appProblems(s).length > 0, true, s);
    for (const s of [
        "description: 'Copy a file to a host. Asks the person first, unless they gave full control.',",
        "'Secrets ShellLeap recognises come back as [REDACTED].'",
        "'With \"ask before changes\", every change (run_command, write_file) opens a window in ShellLeap that shows it.'",
        "'Stored encrypted with your master password. The window never sees it again.'",
        '// the agent never sees it',
    ])
        assert.deepEqual(appProblems(s), [], s);
});

test('old promises are recognised, and honest sentences are not', () => {
    for (const s of [
        'Reads files, logs and status. Never changes anything.',
        'Agents never get your passwords.',
        'Claude Code can use saved servers without being given their <strong>passwords or keys</strong>.',
        'It isn’t given your keys.',
        'Agents use your servers without your keys',
        'The agent never sees a password or key.',
        'No tool returns a saved password or key.',
        'Every action goes in an activity log.',
    ])
        assert.equal(problems(s).length > 0, true, s);
    for (const s of [
        'We used to say that Read only never changes anything.',
        "Don't write that agents never see passwords or keys.",
        "ShellLeap doesn't hand over your saved passwords or keys, but a command an agent runs can print a secret.",
        'Uses the keys loaded in your running SSH agent. ShellLeap never sees the keys.',
        'Type a password without sending it.',
        'Hosts without a key file use your SSH agent.',
        'Read only is a safeguard, not a guarantee.',
    ])
        assert.deepEqual(problems(s), [], s);
});
