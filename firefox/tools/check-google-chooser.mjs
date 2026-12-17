import assert from 'node:assert/strict';
import { accountChooserURL } from '../chrome/content/StillGoogleChooser.sys.mjs';

const callback = 'https://auth.openai.com/api/accounts/callback/google';
const request = 'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=test' +
  '&redirect_uri=' + encodeURIComponent(callback) + '&state=a%20b%2Bc&nonce=abc&code_challenge=xyz';
const chosen = accountChooserURL(request);
assert.equal(chosen, request + '&prompt=select_account');
for (const other of [
  chosen, request + '&prompt=none', request + '&prompt=consent',
  request + '&redirect_uri=https://example.com', request + '&request_uri=test',
  request.replace('auth.openai.com', 'auth.openai.com.example'),
  request.replace('google.com', 'google.com.example'),
  request.replace('v2/auth', 'v2/auth/identifier'),
  request.replace('https:', 'http:'), request.replace('=code', '=token'),
  request.replace('callback%2Fgoogle', 'callback%2Fother'),
]) assert.equal(accountChooserURL(other), null);
console.log('Google chooser scope, prompt handling and parameter preservation passed.');
