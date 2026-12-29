'use strict';
// What the app shows before and around a Bob agent: sign in, engine choice, usage.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { detectLoginPrompt, loginLinkToOpen } = loadTs('src/shared/cliLogin.ts');
const { providerPreset } = loadTs('src/shared/agentProvider.ts');

test("Bob's sign in page is the only address of its site the app opens", () => {
  assert.equal(loginLinkToOpen('bob', 'https://bob.ibm.com/login?state=a'), 'https://bob.ibm.com/login?state=a');
  for (const url of ['https://bob.ibm.com/docs/shell', 'https://bob.ibm.com/login-help?next=x', 'https://bob.ibm.com.evil.test/login', 'https://x.bob.ibm.com/login', 'http://bob.ibm.com/login', 'https://bob.ibm.com/login/../trial']) {
    assert.equal(loginLinkToOpen('bob', url), null, url);
  }
});

test('the link Bob prints when it cannot open the browser is read whole, in any language', () => {
  const screen = 'Ouvrez cette URL pour vous connecter :\r\nhttps://bob.ibm.com/login?redirect=http%3A%2F%2Flocalhost%3A3000\r\n%2Fcallback&state=abc\r\n\r\n Collez ici : \r\n';
  const prompt = detectLoginPrompt('bob', screen);
  assert.equal(prompt.url, 'https://bob.ibm.com/login?redirect=http%3A%2F%2Flocalhost%3A3000%2Fcallback&state=abc');
  assert.deepEqual([prompt.kind, prompt.trusted], ['browser', true]);
  for (let cut = 1; cut < screen.indexOf('Collez') + 1; cut++) {
    assert.equal(detectLoginPrompt('bob', screen.slice(0, cut)), null, `half a link is not offered (${cut})`);
  }
  assert.equal(detectLoginPrompt('bob', 'Docs: https://bob.ibm.com/docs/shell'), null);
});

test('only an engine the app cannot count says so', () => {
  assert.equal(providerPreset('bob').usageUnknown, true);
  assert.equal(providerPreset('claude').usageUnknown, undefined);
});
