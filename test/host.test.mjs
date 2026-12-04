import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, createConnector, safeRoute, validateAuthUrl } from '../src/index.js'

const authURL = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=local-fixture&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&code_challenge=fixture&code_challenge_method=S256&state=fixture'
const LABEL = '『羊先生』Codex'
const attempt = 'a'.repeat(32)
const deviceNotice = {url:'https://auth.openai.com/codex/device', code:'ABCD-12345'}
function fixture(initial, hasGrant, options = {}) {
  let route = initial
  let authorized = hasGrant
  let login, loginCount = 0, revision = 7
  const writes = []
  const ctx = {
    llm: { listConfigurableProviders: () => [{
      provider: 'openai-codex', settingsNs: 'llm-pi-ai', declared: false,
      nativeAuth: { oauth: true }, defaultBaseURL: 'https://chatgpt.com/backend-api',
    }] },
    settings: {
      writable: true,
      describe: () => [{ns:'llm-pi-ai', revision, value: {providers: {'openai-codex': route}}}],
      async mutate(ns, [op], expected) {
        assert.equal(ns, 'llm-pi-ai')
        assert.equal(expected, revision++)
        writes.push(op)
        if (op.path.length === 3) route = {...route, displayName: op.value}
        else route = op.value
      },
    },
    credentials: { describeRecord: async () => authorized ? { configured: true, kind: 'grant' } : { configured: false } },
    authorization: {
      describe: () => ({ methods: [{ id: 'oauth' }] }),
      async begin({ interaction, signal, key, method }) {
        loginCount++
        assert.equal(key, 'llm-pi-ai/openai-codex')
        assert.equal(method, 'oauth')
        const methodChoice = await interaction.prompt({kind: 'select', options: (options.methods ?? ['browser', 'device_code']).map(id => ({id}))})
        assert.equal(methodChoice, options.method ?? 'browser')
        interaction.notify(options.notice ?? (methodChoice === 'device_code' ? deviceNotice : {url: authURL}))
        if (signal.aborted) return {status:'cancelled'}
        return new Promise(resolve => {
          login = () => { authorized = true; resolve({status:'authorized'}) }
          signal.addEventListener('abort', () => resolve({status:'cancelled'}), {once:true})
        })
      },
    },
  }
  const connector = createConnector(ctx, {canListen: async () => true, ...options})
  async function ask(action, extra, authenticated = true) {
    const response = await connector.fetch(new Request('http://127.0.0.1/api/dsh-codex-connect', {
      method:'POST', headers: {'content-type':'application/json', ...(authenticated ? {'x-dsh-codex-connect':'1'} : {})},
      body: JSON.stringify({action,...extra}),
    }))
    return response.json()
  }
  return { ctx, ask, writes, connector, complete: () => login(), loginCount: () => loginCount, route: () => route }
}

test('status only discloses credential existence; existing grant is reused without a new login', async () => {
  const f = fixture({reasoning:'high'}, true)
  assert.deepEqual(await f.ask('status'), {state:'idle', authorized:true, configured:true, named:false, writable:true, ready:false})
  assert.equal((await f.ask('enable')).ready, true)
  assert.equal(f.loginCount(), 0)
  assert.deepEqual(f.writes, [{op:'set', path:['providers','openai-codex','displayName'], value:LABEL}])
  assert.deepEqual(f.route(), {reasoning:'high',displayName:LABEL})
  f.connector.dispose()
})

test('fresh flow uses OAuth link, activates only after authorization', async () => {
  const f = fixture(undefined, false)
  try {
    assert.equal((await f.ask('enable')).code, 'NOT_AUTHORIZED')
    await f.ask('start',{id:attempt})
    const pending = await f.ask('poll',{id:attempt})
    assert.equal(pending.state, 'browser')
    assert.equal(pending.url, authURL)
    assert.equal((await f.ask('poll',{id:'b'.repeat(32)})).code,'NO_ATTEMPT')
    assert.equal(f.writes.length,0)
    f.complete()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(await f.ask('poll',{id:attempt}), {state:'connected'})
    assert.deepEqual(f.writes, [{op:'set',path:['providers','openai-codex'],value:{displayName:LABEL}}])
  } finally { f.connector.dispose() }
})

test('cancel does not add a provider', async () => {
  const f = fixture(undefined, false)
  try {
    await f.ask('start',{id:attempt})
    await f.ask('cancel',{id:attempt})
    assert.equal((await f.ask('poll',{id:attempt})).state,'cancelled')
    assert.equal(f.writes.length,0)
  } finally { f.connector.dispose() }
})

test('origin and transport constraints fail closed', async () => {
  assert.equal(validateAuthUrl(authURL),authURL)
  for (const url of [
    authURL.replace('auth.openai.com','auth.openai.com.example.com'),
    authURL.replace('1455','1456'), authURL+'&redirect_uri=https://example.com',
    authURL+'&code_verifier=bad', authURL+'#not-allowed',
  ]) assert.equal(validateAuthUrl(url), undefined)
  for (const route of [{ apiKeyEnv:'OPENAI_API_KEY' }, { baseURL:'https://proxy.invalid/v1' },
                       { headers:{bad:'x'} }, { models:[{id:'bad',api:'openai-responses'}]}]) assert.equal(safeRoute(route),false)
  const f = fixture({baseURL:'https://proxy.invalid/v1'}, true)
  assert.equal((await f.ask('status')).code,'UNSAFE_ROUTE')
  assert.equal((await f.ask('enable',{},false)).code,'FORBIDDEN')
  assert.equal(f.writes.length,0)
  f.connector.dispose()
})

test('Web device login needs no callback port and only enables after the Host commits the grant', async () => {
  const f = fixture(undefined, false, {method:'device_code', canListen: () => assert.fail('device login must not open a callback port')})
  try {
    await f.ask('start', {id:attempt, method:'device_code'})
    assert.deepEqual(await f.ask('poll', {id:attempt}), {state:'device', url:deviceNotice.url, userCode:deviceNotice.code})
    assert.equal((await f.ask('poll', {id:'b'.repeat(32)})).code, 'NO_ATTEMPT')
    assert.equal((await f.ask('start', {id:'b'.repeat(32), method:'device_code'})).code, 'BUSY')
    assert.equal(f.writes.length, 0)
    f.complete()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(await f.ask('poll', {id:attempt}), {state:'connected'})
    assert.equal(f.writes.length, 1)
    assert.equal((await f.ask('status')).ready, true)
  } finally { f.connector.dispose() }
})

test('Web relogin renews an existing grant through device login', async () => {
  const f = fixture({displayName:LABEL}, true, {method:'device_code'})
  try {
    await f.ask('start', {id:attempt, method:'device_code', renew:true})
    assert.equal((await f.ask('poll', {id:attempt})).state, 'device')
    assert.equal(f.loginCount(), 1)
  } finally { f.connector.dispose() }
})

test('device login never falls back to browser or accepts untrusted verification notices', async () => {
  const unsupported = fixture(undefined, false, {methods:['browser']})
  try {
    await unsupported.ask('start', {id:attempt, method:'device_code'})
    assert.equal((await unsupported.ask('poll', {id:attempt})).code, 'DEVICE_UNSUPPORTED')
    assert.equal(unsupported.writes.length, 0)
  } finally { unsupported.connector.dispose() }
  for (const notice of [
    {...deviceNotice, url:'https://auth.openai.com.example.com/codex/device'},
    {...deviceNotice, url:deviceNotice.url+'?access_token=hidden'},
    {...deviceNotice, url:'http://auth.openai.com/codex/device'},
    {...deviceNotice, code:'bad\ncode'}, {...deviceNotice, code:'x'.repeat(200)},
    {url:deviceNotice.url}, {url:authURL},
  ]) {
    const f = fixture(undefined, false, {method:'device_code', notice})
    try {
      await f.ask('start', {id:attempt, method:'device_code'})
      assert.deepEqual(await f.ask('poll', {id:attempt}), {state:'failed', code:'UNSAFE_AUTH_URL'})
      assert.equal(f.writes.length, 0)
    } finally { f.connector.dispose() }
  }
})

test('device cancellation, timeout and unsafe setting changes clear the code without enabling', async () => {
  for (const reason of ['CANCELLED', 'TIMEOUT', 'UNSAFE_ROUTE']) {
    const f = fixture(undefined, false, {method:'device_code', ...(reason === 'TIMEOUT' ? {loginLimit:10} : {})})
    try {
      await f.ask('start', {id:attempt, method:'device_code'})
      assert.equal((await f.ask('poll', {id:attempt})).state, 'device')
      if (reason === 'CANCELLED') await f.ask('cancel', {id:attempt})
      if (reason === 'TIMEOUT') await new Promise(resolve => setTimeout(resolve, 30))
      if (reason === 'UNSAFE_ROUTE') {
        f.ctx.settings.describe = () => [{ns:'llm-pi-ai', value:{providers:{'openai-codex':{baseURL:'https://proxy.invalid'}}}}]
        f.connector.onSettingsChanged('llm-pi-ai')
      }
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(await f.ask('poll', {id:attempt}), {state:reason === 'CANCELLED' ? 'cancelled' : 'failed', code:reason})
      assert.equal(f.writes.length, 0)
    } finally { f.connector.dispose() }
  }
})

test('unknown login methods fail before beginning authorization', async () => {
  const f = fixture(undefined, false)
  try {
    assert.equal((await f.ask('start', {id:attempt, method:'external'})).code, 'BAD_REQUEST')
    assert.equal(f.loginCount(), 0)
  } finally { f.connector.dispose() }
})

test('device login preserves read-only, callback and error-redaction boundaries', async () => {
  const desktop = fixture(undefined, false, {canListen:async () => false})
  try {
    await desktop.ask('start', {id:attempt, method:'browser'})
    assert.equal((await desktop.ask('poll', {id:attempt})).code, 'CALLBACK_UNAVAILABLE')
    assert.equal(desktop.loginCount(), 0)
  } finally { desktop.connector.dispose() }
  const readOnly = fixture(undefined, false)
  try {
    readOnly.ctx.settings.writable = false
    await readOnly.ask('start', {id:attempt, method:'device_code'})
    assert.equal((await readOnly.ask('poll', {id:attempt})).code, 'READ_ONLY')
    assert.equal(readOnly.loginCount(), 0)
  } finally { readOnly.connector.dispose() }
  const failed = fixture(undefined, false)
  try {
    failed.ctx.authorization.begin = async () => {throw new Error('access_token=fixture-secret-response')}
    await failed.ask('start', {id:attempt, method:'device_code'})
    assert.deepEqual(await failed.ask('poll', {id:attempt}), {state:'failed', code:'DEVICE_SIGN_IN_FAILED'})
    assert.equal(failed.writes.length, 0)
  } finally { failed.connector.dispose() }
})

test('registers the owner-only exact Connection route on Desktop and Web, never a raw web route', async () => {
  for (const [profile, remote, enabled] of [['desktop',false,true], ['desktop',true,true], ['web',true,true], ['other',false,false]]) {
    const routes = []
    const cleanup = []
    let detached = false, removedListener = false
    apply({
      get: key => key === 'profileContext' ? {name:profile} : undefined,
      connection: {allowsRemoteAuthorities:remote, fetch:{register(route) {routes.push(route); return () => {detached=true}}}},
      on(event) {assert.equal(event,'settings/document-updated'); return () => {removedListener=true}},
      effect(fn) {cleanup.push(fn())},
    })
    assert.equal(routes.length, Number(enabled))
    if (enabled) {
      assert.equal(routes[0].path, '/api/dsh-codex-connect')
      assert.deepEqual(routes[0].methods, ['POST'])
      assert.equal(routes[0].requestBody, 'buffered')
      await cleanup[0]()
      assert.equal(detached, true)
      assert.equal(removedListener, true)
    }
  }
})
