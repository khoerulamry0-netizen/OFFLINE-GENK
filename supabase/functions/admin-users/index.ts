import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

const allowedRoles = new Set(['Admin', 'Administrator', 'Picker', 'Packer', 'Shipping', 'Viewer', 'Operator Opname', 'Operator Inbound', 'Finance']);

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

type ErrorLike = { code?: unknown; status?: unknown; message?: unknown } | null | undefined;

// Log only a code/status server-side and give the client a fixed, safe message; raw
// Auth/Postgres messages can expose schema, constraint or internal details.
function failure(status: number, publicMessage: string, context: string, error: ErrorLike) {
  console.error('admin-users ' + context + ' failed', error?.code ?? error?.status ?? 'unknown');
  return response(status, { error: publicMessage });
}

function authErrorMessage(error: ErrorLike, fallback: string) {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? '').toLowerCase();
  if (code === 'email_exists' || code === 'user_already_exists' || message.includes('already')) {
    return 'ID atau email sudah terdaftar.';
  }
  if (code === 'weak_password' || message.includes('password')) {
    return 'Password tidak memenuhi syarat keamanan. Gunakan password yang lebih kuat.';
  }
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
    return 'Terlalu banyak permintaan. Coba lagi beberapa saat lagi.';
  }
  return fallback;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return response(405, { error: 'Method not allowed' });

  const authorization = request.headers.get('Authorization');
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!authorization || !url || !anonKey || !serviceRoleKey) {
    return response(401, { error: 'Sesi atau konfigurasi Supabase tidak tersedia.' });
  }

  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return response(401, { error: 'Sesi masuk tidak valid.' });

  const { data: actor, error: actorError } = await userClient
    .from('profiles')
    .select('role,is_active,branch_id,full_name')
    .eq('id', authData.user.id)
    .maybeSingle();
  if (actorError) {
    console.error('admin-users profile lookup failed', actorError.code);
    return response(500, { error: 'Profil admin gagal diperiksa. Coba masuk ulang atau hubungi administrator.' });
  }
  if (!actor || !actor.is_active || !['Admin', 'Administrator'].includes(actor.role)) {
    return response(403, { error: 'Hanya admin WMS yang dapat mengelola akun.' });
  }

  const serviceClient = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return response(400, { error: 'Format permintaan tidak valid.' });
  }

  const branchId = typeof body.branchId === 'string' && body.branchId.trim() ? body.branchId.trim() : (actor.branch_id || 'CENTER');
  let { data: branch } = await serviceClient.from('branches').select('id').eq('id', branchId).maybeSingle();
  if (!branch && actor.role === 'Administrator') {
    const { data: createdBranch } = await serviceClient
      .from('branches')
      .upsert({ id: branchId, name: branchId }, { onConflict: 'id' })
      .select('id')
      .maybeSingle();
    if (createdBranch) branch = createdBranch;
  }
  if (!branch || (actor.role !== 'Administrator' && branchId !== actor.branch_id)) return response(403, { error: 'Akses cabang ditolak: Cabang "' + branchId + '" tidak terdaftar.' });
  if (actor.role !== 'Administrator' && ['Administrator', 'Finance'].includes(String(body.role))) return response(403, { error: 'Hanya kantor pusat dapat memberikan akses Administrator atau Finance.' });
  const auditAccount = async (action: string, userId: string, details: Record<string, unknown>) => {
    await serviceClient.from('activity_events').insert({ branch_id: branchId, entity_type: 'accounts', entity_id: userId, action,
      actor_id: authData.user.id, actor_name: actor.full_name || authData.user.email || 'Admin',
      after_data: details, reason: 'Pengelolaan akun oleh admin' });
  };
  const action = body.action;
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const role = typeof body.role === 'string' ? body.role : '';
  const targetId = typeof body.userId === 'string' ? body.userId : '';

  if (action === 'create') {
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) || password.length < 8 || password.length > 128 || !fullName || fullName.length > 120 || !allowedRoles.has(role)) {
      return response(400, { error: 'ID, password (minimal 8 karakter), nama, atau peran tidak valid.' });
    }
    // Internal Auth identifier only; no mailbox or email delivery is required.
    const accountEmail = username + '@operators.blues.invalid';
    const { data, error } = await serviceClient.auth.admin.createUser({
      email: accountEmail, password, email_confirm: true,
      user_metadata: { full_name: fullName }
    });
    if (error || !data.user) {
      return failure(400, authErrorMessage(error, 'Akun tidak dapat dibuat. Periksa ID dan password, lalu coba lagi.'), 'create user', error);
    }
    const { error: profileError } = await serviceClient.from('profiles').upsert({
      id: data.user.id,
      email: accountEmail,
      full_name: fullName,
      role,
      branch_id: branchId,
      is_active: true
    }, { onConflict: 'id' });
    if (profileError) {
      await serviceClient.auth.admin.deleteUser(data.user.id);
      return failure(500, 'Profil gagal disimpan. Akun dibatalkan; silakan coba lagi.', 'create profile', profileError);
    }
    await auditAccount('ACCOUNT_CREATE',data.user.id,{username,fullName,role,branch_id:branchId});
    return response(200, { success: true, userId: data.user.id, username });
  }

  if (action === 'invite') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fullName || fullName.length > 120 || !allowedRoles.has(role)) {
      return response(400, { error: 'Email, nama, atau peran tidak valid.' });
    }
    const { data, error } = await serviceClient.auth.admin.inviteUserByEmail(email, {
      data: { full_name: fullName }
    });
    if (error || !data.user) return failure(400, authErrorMessage(error, 'Undangan tidak dapat dibuat.'), 'invite user', error);
    const { error: profileError } = await serviceClient
      .from('profiles')
      .update({ email, full_name: fullName, role, branch_id: branchId, is_active: true })
      .eq('id', data.user.id);
    if (profileError) return failure(500, 'Akun dibuat, tetapi profil belum dapat disimpan.', 'invite profile', profileError);
    await auditAccount('ACCOUNT_CREATE',data.user.id,{email,fullName,role,branch_id:branchId});
    return response(200, { success: true, userId: data.user.id, email });
  }

  if (action === 'update') {
    if (!targetId || !fullName || fullName.length > 120 || !allowedRoles.has(role)) {
      return response(400, { error: 'Profil atau peran tidak valid.' });
    }
    const { data: target } = await serviceClient.from('profiles').select('role,is_active,branch_id').eq('id', targetId).maybeSingle();
    if (!target) return response(404, { error: 'Akun tidak ditemukan.' });
    if (actor.role !== 'Administrator' && (target.branch_id !== actor.branch_id || target.role === 'Administrator')) return response(403, { error: 'Akses akun ditolak.' });
    if (target.is_active && target.role === 'Administrator' && role !== 'Administrator') {
      const { count } = await serviceClient
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'Administrator')
        .eq('is_active', true);
      if ((count ?? 0) <= 1) return response(409, { error: 'Admin terakhir tidak dapat diturunkan perannya.' });
    }
    const { error } = await serviceClient
      .from('profiles')
      .update({ full_name: fullName, role, branch_id: branchId })
      .eq('id', targetId);
    if (error) return failure(400, 'Profil gagal diperbarui. Periksa peran dan cabang, lalu coba lagi.', 'update profile', error);
    await auditAccount('ACCOUNT_UPDATE',targetId,{fullName,role,branch_id:branchId});
    return response(200, { success: true });
  }

  if (action === 'delete') {
    if (!targetId || targetId === authData.user.id) return response(400, { error: 'Akun aktif tidak dapat menghapus dirinya sendiri.' });
    const { data: target } = await serviceClient.from('profiles').select('role,is_active,branch_id').eq('id', targetId).maybeSingle();
    if (!target) return response(404, { error: 'Akun tidak ditemukan.' });
    if (actor.role !== 'Administrator' && (target.branch_id !== actor.branch_id || target.role === 'Administrator')) return response(403, { error: 'Akses akun ditolak.' });
    if (target.is_active && target.role === 'Administrator') {
      const { count } = await serviceClient
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'Administrator')
        .eq('is_active', true);
      if ((count ?? 0) <= 1) return response(409, { error: 'Admin terakhir tidak dapat dihapus.' });
    }
    const { error } = await serviceClient.auth.admin.deleteUser(targetId);
    if (error) return failure(400, 'Akun gagal dihapus. Coba lagi atau hubungi administrator.', 'delete user', error);
    await auditAccount('ACCOUNT_DELETE',targetId,{userId:targetId});
    return response(200, { success: true });
  }

  return response(400, { error: 'Aksi tidak dikenal.' });
});
