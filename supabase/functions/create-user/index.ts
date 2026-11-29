// Edge Function: buat akun login + profil. BELUM DIUJI di Supabase (diuji hanya logikanya secara manual).
// Kunci service_role disediakan otomatis oleh Supabase sebagai env SUPABASE_SERVICE_ROLE_KEY — TIDAK pernah ada di repo/frontend.
import { createClient } from 'npm:@supabase/supabase-js@2'

// CORS: hanya origin aplikasi yang dilayani. Isi secret ALLOWED_ORIGIN (mis. https://pos.takom.id);
// beberapa origin dipisah koma. Bila secret belum diisi, fungsi MENOLAK permintaan (fail-closed) —
// bukan lagi diam-diam terbuka untuk semua situs seperti default '*'.
const ALLOWED = (Deno.env.get('ALLOWED_ORIGIN') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DOMAIN = (Deno.env.get('EMAIL_DOMAIN') ?? 'takom.id').toLowerCase() // samakan dengan migrasi 006
const USERNAME = /^[a-z0-9._-]{2,40}$/

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') ?? ''
  const cors: Record<string, string> = { 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' }
  if (origin && ALLOWED.includes(origin)) cors['Access-Control-Allow-Origin'] = origin
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

  if (ALLOWED.length === 0) return json(503, { error: 'Server belum dikonfigurasi: secret ALLOWED_ORIGIN belum diisi' })
  if (origin && !ALLOWED.includes(origin)) return json(403, { error: 'Origin tidak diizinkan' })
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return json(405, { error: 'Metode tidak diizinkan' })

  const auth = req.headers.get('Authorization')
  if (!auth) return json(401, { error: 'Tidak terautentikasi' })
  const url = Deno.env.get('SUPABASE_URL')!
  const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })

  // Hanya yang punya hak users.create (dicek di database atas nama pemanggil)
  const { data: allowed } = await caller.rpc('has_perm', { p_feature: 'users', p_action: 'c' })
  if (allowed !== true) return json(403, { error: 'Anda tidak punya izin membuat pengguna' })
  const { data: me } = await caller.auth.getUser()

  let b: Record<string, unknown>
  try { b = await req.json() } catch { return json(400, { error: 'Data tidak valid' }) }
  const full_name = String(b.full_name ?? '').trim(), username = String(b.username ?? '').trim().toLowerCase()
  const email = `${username}@${DOMAIN}`
  const password = String(b.password ?? ''), role_id = String(b.role_id ?? '')
  // "Global" = branch_id kosong/null (hanya untuk role lintas cabang); kasir wajib punya cabang.
  const branch_id = String(b.branch_id ?? '').trim()
  // ID karyawan (opsional) dicetak di baris Kasir pada struk. Aturan sama dengan RPC set_user_employee_no (034).
  const employee_no = String(b.employee_no ?? '').trim().toUpperCase()
  if (!full_name || full_name.length > 100) return json(400, { error: 'Nama wajib diisi (maks. 100 karakter)' })
  if (!USERNAME.test(username)) return json(400, { error: 'Username 2–40 karakter: huruf kecil, angka, titik, strip, garis bawah' })
  if (password.length < 8 || password.length > 20) return json(400, { error: 'Kata sandi 8–20 karakter' })
  if (!UUID.test(role_id)) return json(400, { error: 'Role tidak valid' })
  if (branch_id && !UUID.test(branch_id)) return json(400, { error: 'Cabang tidak valid' })
  if (employee_no && !/^[A-Z0-9._/-]{1,40}$/.test(employee_no)) return json(400, { error: 'ID karyawan 1–40 karakter: huruf, angka, titik, strip, garis bawah, atau garis miring' })

  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: role } = await admin.from('roles').select('name,all_branches').eq('id', role_id).maybeSingle()
  if (!role) return json(400, { error: 'Role tidak ditemukan' })
  if (role.name === 'superadmin') return json(403, { error: 'Superadmin dibuat manual lewat SQL, bukan dari aplikasi' })
  if (!branch_id && !role.all_branches) return json(400, { error: 'Role ini wajib punya cabang (hanya role lintas cabang yang boleh Global)' })
  if (branch_id) {
    const { data: branch } = await admin.from('branches').select('id').eq('id', branch_id).eq('is_active', true).maybeSingle()
    if (!branch) return json(400, { error: 'Cabang tidak valid' })
  }

  const { data: created, error: e1 } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (e1 || !created.user) return json(400, { error: /already|registered/i.test(e1?.message ?? '') ? 'Email sudah terdaftar' : 'Gagal membuat akun' })

  const profile: Record<string, unknown> = { id: created.user.id, full_name, branch_id: branch_id || null, role_id, is_active: true }
  if (employee_no) profile.employee_no = employee_no // hanya dikirim bila diisi: akun lama tetap jalan walau kolomnya belum ada
  const { error: e2 } = await admin.from('profiles').insert(profile)
  if (e2) {
    await admin.auth.admin.deleteUser(created.user.id)
    return json(500, { error: /employee_no/.test(e2.message)
      ? 'Kolom ID karyawan belum ada di database. Jalankan migrasi 034 di Supabase, lalu coba lagi (akun dibatalkan).'
      : 'Gagal membuat profil; akun dibatalkan' })
  }

  await admin.from('audit_log').insert({ actor_id: me.user?.id ?? null, action: 'user.create', entity: 'profiles', entity_id: created.user.id, detail: { email, role: role.name, branch: branch_id || 'GLOBAL', employee_no: employee_no || null } })
  return json(200, { id: created.user.id })
})
