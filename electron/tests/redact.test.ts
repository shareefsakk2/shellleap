import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactTerminal, SecretSet, StreamRedactor, REDACTED } from '../services/ai/redact';

const KEY = `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACDLx2bQ0pOq8m1x9tqHn5d2m0n3c4s5zQ1Y8p7r2w3x4AAAAJjZ0g0Z2dIN
-----END OPENSSH PRIVATE KEY-----`;

test('saved secrets are removed, in plain, base64 and URL-encoded form', () => {
    const pw = 'Tr0ub4dor&3xyz';
    const s = new SecretSet([pw]);
    const b64 = Buffer.from(pw).toString('base64');
    const out = redact(`login ${pw} b64 ${b64} url ${encodeURIComponent(pw)} done`, s).text;
    assert.ok(!out.includes(pw));
    assert.ok(!out.includes(b64));
    assert.ok(!out.includes(encodeURIComponent(pw)));
    assert.ok(out.includes('done'));
});

test('short saved secrets only match as whole tokens', () => {
    const s = new SecretSet(['abc12']);
    const out = redact('pass abc12 but not xabc123y', s).text;
    assert.equal(out, `pass ${REDACTED} but not xabc123y`);
});

test('saved private key text is removed, and so is any long line of it', () => {
    const s = new SecretSet([KEY]);
    const line = KEY.split('\n')[2];
    assert.ok(!redact(`cat says:\n${KEY}\n`, s).text.includes(line));
    assert.ok(!redact(`only one line: ${line}`, s).text.includes(line));
});

test('known token patterns are removed', () => {
    const samples = [
        'AKIAIOSFODNN7EXAMPLE',
        'ghp_' + 'a'.repeat(36),
        'xoxb-123456789012-abcdefABCDEF',
        'sk-ant-api03-' + 'Ab1'.repeat(10),
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
        'AIza' + 'B'.repeat(35),
        'sk_live_' + '4eC39HqLyjWDarjtT1zdp7dc',
    ];
    for (const s of samples) assert.ok(!redact(`x ${s} y`).text.includes(s), s);
});

test('values after secret-looking names are removed, names kept', () => {
    const out = redact('DB_PASSWORD=hunter2hunter\napi_key: "zzzyyyxxx"\nexport GITHUB_TOKEN=abcdef123').text;
    assert.ok(out.includes('DB_PASSWORD='));
    assert.ok(!out.includes('hunter2hunter'));
    assert.ok(!out.includes('zzzyyyxxx'));
    assert.ok(!out.includes('abcdef123'));
});

test('passwords in URLs and auth headers are removed', () => {
    const out = redact('postgres://app:s3cretpw@db:5432/x\nAuthorization: Bearer abc.def.ghi').text;
    assert.ok(!out.includes('s3cretpw'));
    assert.ok(out.includes('postgres://app:'));
    assert.ok(!out.includes('abc.def.ghi'));
});

test('private key blocks are removed even when nothing is saved', () => {
    const out = redact(`before\n${KEY}\nafter`).text;
    assert.ok(!out.includes('b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ'));
    assert.ok(out.startsWith('before'));
    assert.ok(out.endsWith('after'));
});

test('ordinary output is left alone', () => {
    const text = [
        'commit 3f2a9c1e4b7d8f0a6c5e2d1b9a8f7e6d5c4b3a21',
        'nginx: [error] 1234#0: *5 connect() failed (111: Connection refused)',
        '/usr/share/doc/libSomeLongLibraryName/changelog.Debian.gz',
        'tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=812,fd=6))',
    ].join('\n');
    assert.equal(redact(text).text, text);
});

test('random-looking long tokens are removed', () => {
    const tok = 'q8Zr3Kp0Lx7Vn2Tb5Wc9Yh1Jm4Fd6Gs0Ae';
    assert.ok(!redact(`token ${tok}`).text.includes(tok));
});

test('a secret split across stream chunks is still removed', () => {
    const pw = 'CorrectHorseBattery9';
    const r = new StreamRedactor(new SecretSet([pw]));
    let out = '';
    out += r.push('line one\nthe password is Correct');
    out += r.push('HorseBattery9 and more\n');
    out += r.flush();
    assert.ok(!out.includes(pw));
    assert.ok(out.includes('line one'));
    assert.ok(out.includes('and more'));
});

test('a key block split across many chunks is still removed', () => {
    const r = new StreamRedactor();
    let out = '';
    for (const ch of KEY.match(/[\s\S]{1,20}/g)!) out += r.push(ch);
    out += r.flush();
    assert.ok(!out.includes('QyNTUxOQAAACDLx2bQ0pOq8m1x9tqHn5d2m0n3c4s5zQ1Y8p7r2w3x4'));
});

test('every vault secret planted in output is removed', () => {
    const secrets = ['p@ssw0rd-prod-1', 'my-passphrase-xyz', KEY, 'sk-or-v1-0123456789abcdefghij', 'typed-at-prompt-99'];
    const set = new SecretSet(secrets);
    const planted = `start\n${secrets.join('\nnoise ')}\nend`;
    const out = redact(planted, set).text;
    for (const s of secrets) {
        for (const line of s.split('\n')) if (line.length >= 16 && !line.startsWith('-----')) assert.ok(!out.includes(line), line);
        if (!s.includes('\n')) assert.ok(!out.includes(s), s);
    }
});

test('a known token format inside a random-looking run is named by its format', () => {
    const r = redact('API=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n');
    assert.equal(r.text, '[REDACTED]\n');
    assert.ok(!r.counts['random-token'], JSON.stringify(r.counts));
});

test('stream drain releases finished lines but never half a secret or an open key', () => {
    const pw = 'hunter2-very-secret';
    const r = new StreamRedactor(new SecretSet([pw]));
    assert.equal(r.push('line one\nuses hunter2-'), '');
    const first = r.drain();
    assert.equal(first, 'line one\n');
    assert.equal(r.drain(), '');
    const rest = r.push('very-secret ok\n') + r.drain() + r.flush();
    assert.ok(!rest.includes('very-secret'), rest);
    assert.ok(rest.includes(REDACTED));

    const k = new StreamRedactor();
    k.push('a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n');
    const out = k.drain();
    assert.equal(out, 'a\n');
    const end = k.push('AAAA\n-----END OPENSSH PRIVATE KEY-----\nafter\n') + k.drain() + k.flush();
    assert.ok(!end.includes('b3BlbnNzaC1rZXktdjEAAAAA'), end);
});

test('terminal text: a secret the shell wrapped across lines is removed from both lines', () => {
    const s = new SecretSet();
    s.add('secretpw');
    // What busybox ash echoed for a long typed command: the wrap fell inside the password
    const r = redactTerminal('$ echo token PGPASSWORD=sec\r\r\nretpw done\r\ntoken PGPASSWORD=secretpw done\r\n', s);
    assert.doesNotMatch(r.text, /sec\r|retpw|secretpw/);
    assert.match(r.text, /done\r\ntoken/, 'the rest of the lines stay');
    const k = redactTerminal('key AKIAIOSFOD\nNN7EXAMPLE here\n');
    assert.doesNotMatch(k.text, /AKIAIOSFOD|NN7EXAMPLE/);
    // Two ordinary short lines aren't joined into one "random" value
    assert.equal(redactTerminal('ab12cd\nef34gh\n').text, 'ab12cd\nef34gh\n');
    // bash readline at the wrap: last char, CR, then that char again on the next row
    const b = redactTerminal('\u0007echo token PGPASSWORD=secretpw_abc\rcdefgh done\r\n', new SecretSet(['secretpw_abcdefgh']));
    assert.doesNotMatch(b.text, /secretpw|defgh/);
    assert.match(b.text, / done\r\n$/);
});

test('passwords in variables, command options and docker config are removed', () => {
    const s = new SecretSet([]);
    const cases: [string, string][] = [
        ['DB_PASS=hunter2secret', 'hunter2secret'],
        ['mysql -u root -pS3cretPw app', 'S3cretPw'],
        ['psql --password s3cretvalue', 's3cretvalue'],
        ['sshpass -p Wh4tever ssh host', 'Wh4tever'],
        ['{"auths":{"registry":{"auth":"dXNlcjpwYXNzd29yZA=="}}}', 'dXNlcjpwYXNzd29yZA=='],
    ];
    for (const [input, secret] of cases) {
        const out = redact(input, s).text;
        assert.ok(!out.includes(secret), `${input} -> ${out}`);
    }
    // Words that only contain "pass" are left alone
    assert.equal(redact('BYPASS_CACHE=yes', s).text, 'BYPASS_CACHE=yes');
});

test('long file paths are not taken for keys', () => {
    const path = '/tmp/claude-1000/-home-afx-Experiments-tunnelx/84e27d02-599c-4390-881c-92422bd684c5/scratchpad/sltools/up.txt';
    assert.equal(redact(`local: ${path}`).text, `local: ${path}`);
    // A real key inside a path is still removed
    const key = 'Zx9Qw3Er7Ty1Ui5Op2As8Df4Gh6Jk0LmNbVcX';
    assert.equal(redact(`/srv/my-app/${key}/x`).text, `/srv/my-app/${REDACTED}/x`);
    // base64 keys with "/" still go
    assert.ok(redact('k=Ab3/xY9+Qw2Er5Ty8Ui1Op4As7Df0GhJkLmNb').text.includes(REDACTED));
});
