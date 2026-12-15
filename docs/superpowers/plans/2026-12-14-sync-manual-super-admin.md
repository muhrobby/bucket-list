# Sync Manual Super Admin Implementation Plan

**Status: arsip — jangan dieksekusi.** Pemilik memutuskan pembaruan melalui cache yang ada sudah cukup.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Super Admin dapat menerapkan edit manual di Google Sheets melalui dua tombol, tanpa menunggu cache kedaluwarsa.

**Architecture:** Gunakan loader Sheets dan cache Redis yang sudah dipakai aplikasi. Backend mengautentikasi pemanggil, membaca snapshot segar, lalu menerbitkannya ke key yang dibaca aplikasi. Panel React memanggil dua endpoint tetap dan hanya menyatakan berhasil setelah backend mengonfirmasi publikasi.

**Tech Stack:** Node.js ESM, Express, Redis, Google Sheets, React/TypeScript, shadcn/ui, `node:test`; tanpa dependency baru.

**Spec:** [Kontrak yang disetujui](#kontrak-yang-disetujui) di dokumen ini. Acuan kode: branch `stg`, commit `5a87988`. Semua path relatif dari root repo.

## Global Constraints

- Role ID berupa string `'1'`; `'2'` dan `'3'` dilarang. Role berasal dari sesi backend, tidak dari body atau frontend.
- Tepat dua tombol aksi: `Sync Sheet Auth` dan `Sync Bucket List`. Bucket mencakup data utama **dan** opsi feedback TP/reason.
- Tidak menulis Google Sheet, mengganti spreadsheet ID, scope, password, token, sesi massal, TTL, atau jadwal. Tidak memakai worktree. Tidak menguji dengan data produksi.
- Untuk frontend: baca `docs/llms.txt`, gunakan skill dan MCP shadcn, wrapper lokal dan tombol rounded. Pertahankan guard navigasi yang sudah ada.
- Kerjakan satu task per giliran. Baca hanya file pada task dan kontrak bersama. Catat command, hasil aktual, serta file yang berubah di handoff. Jangan menandai UAT lulus jika hanya unit test yang dijalankan.

---

## Kontrak yang disetujui

| Tombol | Request (Bearer; tanpa body/query) | Sumber → key cache | Respons sukses persis |
|---|---|---|---|
| Sync Sheet Auth | `POST /api/v1/admin/sync/auth` | `user`, `role`, `store` → `master`, 60 detik | `200 {"target":"auth","synced":true}` |
| Sync Bucket List | `POST /api/v1/admin/sync/bucket` | data + input → `bucket-source`, 30 detik; TP + reason → `feedback-options`, 300 detik | `200 {"target":"bucket","synced":true}` |

Durasi tersebut **TTL sejak penulisan cache**, bukan cron. `backend/src/server.js:22-24,72-102` menetapkan durasi; `backend/src/cache.js` membaca Sheets pada cache miss. Halaman yang terbuka tidak otomatis mendapat push. Beberapa jalur tulis/verifikasi sudah memakai loader segar; jangan mengubahnya. Auth sync tidak menjanjikan logout seluruh perangkat: request terproteksi berikutnya tetap menjalani validasi sesi normal di `backend/src/auth.js`.

## Peta pekerjaan

| Task | File produksi | Test / acuan |
|---|---|---|
| 1. Publikasi cache | `backend/src/redis.js`, `backend/src/cache.js`, `backend/src/server.js` | `backend/test/redis-unit.test.js`, `backend/test/redis.test.js` |
| 2. Endpoint | `backend/src/app.js`, `backend/src/server.js` | Buat `backend/test/manual-sync-http.test.js`; daftarkan di `backend/package.json`; fixture acuan `backend/test/monitoring-http.test.js` |
| 3. Client | `frontend/src/auth/session.ts`, `frontend/src/auth/auth-provider.tsx` | `frontend/test/session.test.ts` |
| 4. Panel dan navigasi | Buat `frontend/src/articles/manual-sync-panel.tsx`; ubah `frontend/src/articles/articles-page.tsx`, `frontend/src/components/article-shell.tsx`, `frontend/src/components/app-sidebar.tsx` | UAT di akhir Task 4; `docs/MEMORY.md` untuk status |

### Task 1: Terbitkan snapshot segar tanpa sukses palsu

**Consumes:** `createRedisServices({client,namespace})`, `cacheKey(name)`, tiga `loadFresh…()` dan serializer master existing di `server.js`. **Produces:** `cache.publish(entries): Promise<void>`, dengan `entries: Array<{name:string,value:unknown,ttlSeconds:number}>`; `manualSync.auth(): Promise<void>` dan `manualSync.bucket(): Promise<void>` dibuat di `start()`.

- [ ] Tambahkan test lebih dulu di `redis-unit.test.js`. Pakai `makeFakeRedisClient` lokal. Isi key lebih dulu dengan nilai lama, publish snapshot baru, baca melalui `cache.get`, dan cek TTL. Berikut kontrak test inti:

```js
const client = makeFakeRedisClient()
const { cache } = createRedisServices({ client, namespace: 'bucket-list:test' })
await cache.set('bucket-source', { version: 1 }, 30)
await cache.publish([
  { name: 'bucket-source', value: { version: 2 }, ttlSeconds: 30 },
  { name: 'feedback-options', value: { version: 3 }, ttlSeconds: 300 },
])
assert.deepEqual(await cache.get('bucket-source'), { version: 2 })
assert.deepEqual(await cache.get('feedback-options'), { version: 3 })
```

- [ ] Jalankan `node --test backend/test/redis-unit.test.js`. Merah pertama: `cache.publish is not a function`. Implementasikan `publish` sebagai satu operasi Redis untuk semua key: serialisasi JSON dan validasi seluruh entri sebelum mengirim. Gunakan `client.eval` seperti limiter existing; `keys = entries.map(e => cacheKey(e.name))`, `arguments = entries.flatMap(e => [JSON.stringify(e.value), String(e.ttlSeconds)])`. Terima hanya panjang 1 atau 2, JSON string terdefinisi, nama nonkosong dan TTL integer positif. Script untuk data yang sudah divalidasi:

```lua
for i = 1, #KEYS do
  redis.call('SET', KEYS[i], ARGV[2*i-1], 'EX', ARGV[2*i])
end
return #KEYS
```

  Cek balasan persis jumlah key; error/hasil lain harus reject. Jangan pakai `cache.set` existing untuk manual sync: ia sengaja menelan error. Tambahkan penanganan script spesifik pada fake `eval` **sebelum** cabang limiter; di suite Redis nyata uji dua key terisi dan masing-masing TTL `>0` dan `<=` nilai kontrak. Pakai namespace test existing.

- [ ] Cegah pembacaan biasa yang sudah berjalan menimpa hasil manual baru: pada pengisian **cache miss** pakai `SET ... NX EX` (bentuk opsi `condition: 'NX'` dan `expiration: {type:'EX',value:ttlSeconds}` sudah ada di `redis.js`). Jika NX ditolak, pembaca yang sedang berjalan boleh menyelesaikan respons lamanya; request baru harus mendapat snapshot hasil sync. Pertahankan fallback saat Redis down. Untuk entry korup, jangan menghapus key tanpa syarat: biarkan TTL membersihkan entry; selama itu loader tetap melayani hasil segar. Tambahkan test berikut sesudah `publish` di atas:

```js
await cache.set('bucket-source', { version: 1 }, 30) // cache fill terlambat
assert.deepEqual(await cache.get('bucket-source'), { version: 2 })
client.eval = async () => { throw new Error('fixture: redis unavailable') }
await assert.rejects(cache.publish([{ name: 'master', value: {}, ttlSeconds: 60 }]))
```

- [ ] Di `server.js`, ekstrak fungsi `serializeMaster` dari callback `serialize` di `createCachedLoader` tanpa mengubah shape: `{accounts: master.accounts, roleIds: [...master.roleIds], stores: [...master.stores.entries()]}`. Gunakan fungsi sama untuk jalur biasa dan manual. Pertahankan `deserialize`. Tambahkan wiring ini **setelah** ketiga loader terbentuk:

```js
const manualSync = {
  async auth() {
    const value = serializeMaster(await loadFreshMaster())
    await cache.publish([{ name: 'master', value, ttlSeconds: MASTER_CACHE_TTL_SECONDS }])
  },
  async bucket() {
    const [source, options] = await Promise.all([loadFreshBucketSource(), loadFreshFeedbackOptions()])
    await cache.publish([
      { name: 'bucket-source', value: source, ttlSeconds: BUCKET_CACHE_TTL_SECONDS },
      { name: 'feedback-options', value: options, ttlSeconds: FEEDBACK_OPTIONS_CACHE_TTL_SECONDS },
    ])
  },
}
```

  Untuk menguji wiring tanpa menjalankan `start()`, ekstrak blok ini sebagai factory `createManualSync({ loadFreshMaster, loadFreshBucketSource, loadFreshFeedbackOptions, cache })` di `backend/src/cache.js`; tempatkan `serializeMaster` dan tiga konstanta TTL di sana, export untuk `server.js`. `server.js` membuat **satu** instance factory. Jangan menyalin konstanta. Uji factory di `redis-unit.test.js`: loader options reject → nol panggilan publish; Auth → master saja dengan array, bukan Set/Map; Bucket → dua entry satu panggilan; publish reject → method reject. Gunakan snapshot fixture tanpa data akun nyata. Untuk klik serentak target sama di satu proses, simpan satu promise per target selama operasi dan bersihkan dalam `finally`; kedua pemanggil menunggu hasil yang sama. Redis menerbitkan satu pasangan bucket utuh per operasi; ini bukan transaksi pembacaan lintas tab Google Sheets.
- [ ] Jalankan `node --test backend/test/redis-unit.test.js` dan `npm --prefix backend run test:redis` dengan Redis test terisolasi. Jika Redis test tidak tersedia, laporkan terpisah. Checkpoint: `feat: publish fresh sheet snapshots to cache`.

### Task 2: Pasang dua endpoint khusus role 1

**Consumes:** dua method `manualSync` Task 1. **Produces:** kontrak HTTP pada tabel. File: `backend/src/app.js` (`createApp`, sebelum fallback 404), `backend/src/server.js` (panggilan `createApp`), `backend/test/manual-sync-http.test.js`, `backend/package.json`.

- [ ] Buat suite memakai `startServer`, token fixture a/b/c, stub `auth.authenticate`, limiter dan `request` dari `monitoring-http.test.js`. Di fixture baru inject `manualSync: {auth: async () => calls.push('auth'), bucket: async () => calls.push('bucket')}` dengan `const calls = []`. Assertion inti:

```js
for (const target of ['auth', 'bucket']) {
  const path = '/api/v1/admin/sync/' + target
  const before = calls.length
  for (const [role, status] of [[undefined, 401], ['b', 403], ['c', 403]]) {
    assert.equal((await request(path, role, 'POST')).status, status)
  }
  assert.equal((await request(path, 'a', 'GET')).status, 404)
  assert.equal((await request(path + '?target=auth', 'a', 'POST')).status, 400)
  assert.equal(calls.length, before)
  const res = await request(path, 'a', 'POST')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await res.json(), { target, synced: true })
  assert.deepEqual(calls.slice(before), [target])
}
```

- [ ] Jalankan `node --test backend/test/manual-sync-http.test.js`; merah: endpoint mengembalikan 404 pada POST valid. Tambahkan `manualSync` opsional pada argumen `createApp`; pasang dependency di `server.js`. Di `app.js`, daftarkan path literal dari array konstan, bukan `:target` atau URL kiriman pengguna:

```js
for (const target of ['auth', 'bucket']) {
  app.post(`/api/v1/admin/sync/${target}`, requireStore, async (req, res, next) => {
    if (res.locals.principal.roleId !== '1') return next(fault('ACCESS_DENIED'))
    if (req.originalUrl.includes('?') || req.headers['transfer-encoding'] ||
        Number(req.headers['content-length'] ?? 0) !== 0) return next(fault('INVALID_REQUEST'))
    try {
      await manualSync[target]()
    } catch {
      return next(fault('SERVICE_UNAVAILABLE'))
    }
    res.status(200).json({ target, synced: true })
  })
}
```

- [ ] Lengkapi suite: dependency tidak dipasang dan rejection dari service → `503` tanpa pesan upstream; limiter menolak → `429` dan `Retry-After`, nol sync; POST body `{}` → `400`; target asing/HEAD → `404`. `requireStore` dapat membaca master untuk autentikasi: ukur **panggilan manualSync**, bukan semua pembacaan Sheets. Jangan mengembalikan snapshot atau hasil internal service.
- [ ] Tambahkan `test/manual-sync-http.test.js` ke daftar eksplisit script `test` backend. Jalankan test target lalu `npm --prefix backend test`. Checkpoint: `feat: restrict manual sync routes to super admins`.

### Task 3: Hubungkan session client dan provider

**Consumes:** dua POST Task 2. **Produces:** `export type SyncTarget = 'auth' | 'bucket'` serta `manualSync(target: SyncTarget, signal?: AbortSignal): Promise<void>` pada session client dan auth context. File: `frontend/src/auth/session.ts`, `frontend/src/auth/auth-provider.tsx`, `frontend/test/session.test.ts`.

- [ ] Tambahkan test di `session.test.ts` memakai `baseUrl`, `json`, `user`, `token`, `expiresAt`, `now`, `makeMemoryStorage()` lokal. Contoh kasus sukses + target palsu:

```ts
const paths: string[] = []
const client = createSessionClient({ baseUrl, storage: makeMemoryStorage(), now,
  fetchImpl: async (input, init) => {
    const path = String(input).slice(baseUrl.length)
    if (path === '/auth/login') return json({ user, token, expiresAt })
    paths.push(path)
    assert.equal(init?.method, 'POST')
    assert.equal(init?.body, undefined)
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}`)
    return json({ target: path.endsWith('/auth') ? 'auth' : 'bucket', synced: true })
  },
})
await client.login('00123', ' pass ')
await client.manualSync('auth')
await client.manualSync('bucket')
await assert.rejects(client.manualSync('other' as 'auth'))
assert.deepEqual(paths, ['/admin/sync/auth', '/admin/sync/bucket'])
```

- [ ] Jalankan `npm --prefix frontend run test:auth`; merah: `client.manualSync is not a function`. Tambahkan method pada interface dan objek `return` di `createSessionClient`. Implementasi di scope `authorizedRequest`:

```ts
async function manualSync(target: SyncTarget, signal?: AbortSignal): Promise<void> {
  if (target !== 'auth' && target !== 'bucket') throw new SessionError('INVALID_REQUEST', 400, 'Target sync tidak valid.')
  const path = target === 'auth' ? '/admin/sync/auth' : '/admin/sync/bucket'
  const result = await authorizedRequest(path, { method: 'POST' }, {
    timeout: 'Hasil sinkronisasi belum terkonfirmasi. Coba lagi.',
    invalidJson: 'Respons sinkronisasi tidak valid.',
  }, signal)
  if (!result || typeof result !== 'object' || !('target' in result) || result.target !== target ||
      !('synced' in result) || result.synced !== true) {
    throw new SessionError('INVALID_RESPONSE', 502, 'Respons sinkronisasi tidak valid.')
  }
}
```

- [ ] Di provider, tambah signature pada `AuthContextValue`. Salin bentuk callback `sourceImportConfirm` dengan nama `manualSync`, argumen `(target: SyncTarget, signal?: AbortSignal)` dan `await activeClient.manualSync(target, signal)`; pertahankan `requireClient`, `opRef.current`, `handleAuthFailure`, rethrow, dependency array. Tambahkan callback ke objek `value` serta dependency `useMemo`. Jangan membuka akses POST generik.
- [ ] Tambah kasus receipt salah target, `synced:false`, respons non-JSON, dan `503`: semuanya reject tanpa sukses. Jalankan `npm --prefix frontend run test:auth` dan `npm --prefix frontend run build`. Checkpoint: `feat: add typed manual sync client`.

### Task 4: Menu, dua tombol, dan hasil yang terlihat pengguna

**Consumes:** `useAuth().manualSync`, `SyncTarget`. **Produces:** default export `ManualSyncPanel({onBucketSynced}: {onBucketSynced: () => void})`, page key `'manual-sync'`, callback shell/sidebar `onShowManualSync?: () => void`.

- [ ] Baseline UAT merah: login fixture role 1, buka sidebar; `Sinkronisasi Data` belum ada. Pakai `frontend/src/articles/manual-sync-panel.tsx` untuk panel. Gunakan Card, Button, Spinner lokal. Buat dua baris dari literal `[['auth','Sync Sheet Auth'], ['bucket','Sync Bucket List']] as const`. Keterangan Auth: `Baca ulang user, role, dan store.` Keterangan Bucket: `Baca ulang data, input, dan opsi feedback TP/reason.` Jangan memulai fetch saat panel dibuka.
- [ ] Simpan `busy` dan pesan hasil lokal; simpan request aktif di `useRef<AbortController | null>(null)`. Handler berikut menjadi satu-satunya pemicu; cleanup unmount membatalkan controller dan mengosongkan ref. Disable kedua tombol saat busy, tetapi tampilkan spinner dan `Menyinkronkan…` hanya pada target aktif. Render hasil dengan `role="status"` atau error dengan `role="alert"`.

```tsx
async function run(target: SyncTarget) {
  if (active.current) return
  const controller = new AbortController()
  active.current = controller
  setBusy(target)
  setMessage('')
  setFailed(false)
  try {
    await manualSync(target, controller.signal)
    if (controller.signal.aborted) return
    if (target === 'bucket') onBucketSynced()
    setMessage(target === 'auth' ? 'Sheet Auth berhasil disinkronkan.' : 'Bucket List berhasil disinkronkan.')
  } catch {
    if (!controller.signal.aborted) {
      setFailed(true)
      setMessage('Sinkronisasi belum terkonfirmasi. Coba lagi.')
    }
  } finally {
    if (active.current === controller) active.current = null
    if (!controller.signal.aborted) setBusy(null)
  }
}
```

- [ ] Di `articles-page.tsx`, tambahkan lazy import dan `Suspense` sebagaimana `SourceImportPanel`. Tambah `showManualSync`, `canSync = user?.roleId === '1'`, `manualSyncVisible = showManualSync && canSync`. Masukkan `'manual-sync'` dalam union pending navigation. Di `executeShowList` reset `showManualSync` ke false. `executeShowManualSync()` memanggil `executeShowList()` lalu `setShowManualSync(true)`. Handler request keluar awal jika `!canSync || showManualSync || offlineImportBusy`; jika `shouldGuardNavigation` simpan `'manual-sync'`; selain itu jalankan `executeShowManualSync()`. Tambah cabang serta dependency di `handleConfirmNavigation`. Masukkan `manualSyncVisible` ke kondisi hide artikel. Render panel hanya ketika visible.
- [ ] Saat bucket sukses, buang juga opsi feedback lokal dan ambil ulang daftar pada tab admin; jangan pakai `executeRefresh` karena ada cooldown. Pasang callback pada panel:

```tsx
<ManualSyncPanel onBucketSynced={() => {
  setCachedFeedbackOptions(null)
  setRefreshVersion(version => version + 1)
}} />
```

- [ ] Di `article-shell.tsx` dan `app-sidebar.tsx`, perluas union `activePage` dan pass-through `onShowManualSync`. Set breadcrumb `Sinkronisasi Data`. Dari page kirim callback hanya untuk `canSync && !offlineImportBusy`. Sidebar render item hanya jika `user?.roleId === '1' && onShowManualSync`; gunakan pola `SidebarMenuButton`, `aria-current="page"`, tutup sidebar mobile setelah pilih. Jangan memakai `canMonitor` atau `canManageSource` untuk sync karena keduanya juga menerima role 2.
- [ ] Jalankan `npm --prefix frontend run test:auth`, `npm --prefix frontend run test:articles`, `npm --prefix frontend run lint`, `npm --prefix frontend run build`, `npm --prefix backend test`, `git diff --check`. Semua wajib hijau atau dilaporkan sebagai blocker dengan command dan error aktual.
- [ ] UAT di fixture/staging terisolasi: hangatkan cache lewat login/list/feedback, edit nama toko fixture, satu nilai artikel, satu label reason valid. Klik **sebelum TTL**. Verifikasi Auth lewat request profil/login baru; verifikasi Bucket lewat list dan pembukaan kembali opsi feedback. Periksa Network: satu POST per klik, tanpa payload snapshot. Klik ganda sebelum request selesai → satu POST. Paksa opsi gagal saat data utama berhasil dibaca → `503`, tidak ada pesan sukses; kedua cache lama tetap tersedia selama TTL. Coba role 2/3: menu hilang dan kedua POST `403`. Coba mobile/keyboard, navigasi dengan feedback belum disimpan, dan kembali dari menu sync ke daftar. Ulangi dengan jaringan lambat: timeout menampilkan hasil belum terkonfirmasi, tanpa retry otomatis. Catat hasil per skenario, bukan hanya screenshot tombol.
- [ ] Perbarui `docs/MEMORY.md` dengan status otomasi dan UAT terpisah. Checkpoint: `feat: add super admin sheet sync panel`. Setelah setiap checkpoint, commit hanya jika workflow pemilik mengizinkan; stage hanya path task bersangkutan.

## Prompt singkat untuk agent pelaksana

> Baca Global Constraints, Kontrak, dan task pertama yang belum selesai di plan ini. Ikuti signature dan file yang disebut. Mulai dari test merah, lakukan perubahan minimum, jalankan command checkpoint. Laporkan file, hasil test, dan sisa UAT. Jika simbol repo berbeda dari acuan, cari nama dengan `rg` di file yang ditunjuk; bila kontrak berbeda, laporkan selisih sebelum mengubah scope. Jangan deploy atau menjalankan sync di produksi.
