// A stand-in for a Bitwarden server, for the probe only: one made-up account with one made-up login, on this computer.
// It checks no password. Its answers are only as complete as the browser extension 2026.11.2 needs to sign in and fill.
//
//   node fake-vault.mjs [port]      e-mail: probe@example.com   master password: correct-horse-probe
import { createCipheriv, createHmac, generateKeyPairSync, hkdfSync, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 9977);
const email = 'probe@example.com';
const iterations = 600_000;
const now = new Date().toISOString();

/** Bitwarden's "2." text: AES-256-CBC with an HMAC-SHA256 over the IV and the content. */
function encrypt(data, key) {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', key.subarray(0, 32), iv);
  const content = Buffer.concat([cipher.update(data), cipher.final()]);
  const mac = createHmac('sha256', key.subarray(32)).update(iv).update(content).digest();
  return `2.${[iv, content, mac].map((part) => part.toString('base64')).join('|')}`;
}

/** The second half of HKDF alone: with one block it is a single HMAC. */
const expand = (key, info) => createHmac('sha256', key).update(info).update(Buffer.from([1])).digest();
const masterKey = pbkdf2Sync('correct-horse-probe', email, iterations, 32, 'sha256');
const userKey = randomBytes(64);
const wrappedUserKey = encrypt(userKey, Buffer.concat([expand(masterKey, 'enc'), expand(masterKey, 'mac')]));
const pair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
});
const wrappedPrivateKey = encrypt(pair.privateKey, userKey);
const secret = (text) => encrypt(Buffer.from(text), userKey);

const userId = randomUUID();
const kdf = { kdfType: 0, iterations, memory: null, parallelism: null };
const unlock = { kdf, masterKeyEncryptedUserKey: wrappedUserKey, salt: email };
const accountKeys = {
  publicKeyEncryptionKeyPair: { publicKey: pair.publicKey.toString('base64'), wrappedPrivateKey, signedPublicKey: null },
  signatureKeyPair: null,
  securityState: null,
};
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = () => {
  const seconds = Math.floor(Date.now() / 1000);
  const claims = { sub: userId, email, name: 'Probe', email_verified: true, premium: false, iss: `http://localhost:${port}/identity`, nbf: seconds, exp: seconds + 3600, amr: ['Application'], sstamp: 'probe', scope: ['api', 'offline_access'] };
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.${part('probe')}`;
};

const login = {
  id: randomUUID(), type: 1, name: secret('Test login page'), notes: null, favorite: false, reprompt: 0, edit: true, viewPassword: true,
  permissions: { delete: true, restore: true }, organizationUseTotp: false, organizationId: null, folderId: null, collectionIds: [],
  creationDate: now, revisionDate: now, deletedDate: null, archivedDate: null, attachments: null, fields: null, passwordHistory: null, key: null,
  login: {
    username: secret('person@example.com'), password: secret('made-up-password-1'), totp: null, passwordRevisionDate: null, autofillOnPageLoad: null,
    uri: secret('http://localhost'), uris: [{ uri: secret('http://localhost'), uriChecksum: null, match: null }], fido2Credentials: null,
  },
};

const answers = {
  '/identity/accounts/prelogin/password': () => ({ kdf: 0, kdfIterations: iterations, kdfMemory: null, kdfParallelism: null, kdfSettings: kdf, salt: email }),
  '/identity/connect/token': () => ({
    access_token: token(), expires_in: 3600, token_type: 'Bearer', refresh_token: 'probe', scope: 'api offline_access',
    Key: wrappedUserKey, PrivateKey: wrappedPrivateKey, AccountKeys: accountKeys, Kdf: 0, KdfIterations: iterations,
    ForcePasswordReset: false, ResetMasterPassword: false, ApiUseKeyConnector: false, MasterPasswordPolicy: { Object: 'masterPasswordPolicy' },
    UserDecryptionOptions: { HasMasterPassword: true, MasterPasswordUnlock: unlock, Object: 'userDecryptionOptions' },
  }),
  '/api/config': () => ({
    version: '2026.11.2', gitHash: 'probe', server: { name: 'probe', url: '' }, featureStates: {}, settings: { disableUserRegistration: true }, object: 'config',
    environment: { vault: `http://localhost:${port}`, api: `http://localhost:${port}/api`, identity: `http://localhost:${port}/identity`, notifications: '', sso: '' },
  }),
  '/api/devices/knowndevice': () => true,
  '/api/accounts/revision-date': () => Date.parse(now),
  '/api/sync': () => ({
    object: 'sync', folders: [], collections: [], policies: [], sends: [], ciphers: [login],
    domains: { equivalentDomains: [], globalEquivalentDomains: [], object: 'domains' },
    userDecryption: { masterPasswordUnlock: unlock },
    profile: {
      object: 'profile', id: userId, name: 'Probe', email, emailVerified: true, premium: false, premiumFromOrganization: false, culture: 'en-US',
      twoFactorEnabled: false, key: wrappedUserKey, privateKey: wrappedPrivateKey, accountKeys, avatarColor: null, creationDate: now, securityStamp: 'probe',
      forcePasswordReset: false, usesKeyConnector: false, verifyDevices: false, organizations: [], providers: [], providerOrganizations: [],
    },
  }),
};

createServer((request, response) => {
  const path = request.url.split('?')[0].replace(/\/$/, '');
  request.resume();
  request.on('end', () => {
    const answer = request.method === 'OPTIONS' ? () => ({}) : answers[path];
    // The name of the request only: what the extension sends about the password is nobody's business, not even here.
    console.log(request.method, path, answer ? 200 : 404);
    response.writeHead(answer ? 200 : 404, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': request.headers.origin ?? '*',
      'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] ?? '*',
      'Access-Control-Allow-Methods': '*',
      'Access-Control-Allow-Credentials': 'true',
    });
    response.end(JSON.stringify(answer ? answer() : { message: 'not in the probe' }));
  });
}).listen(port, '127.0.0.1', () => console.log(`fake vault on http://localhost:${port}`));
