import { useState, type FormEvent } from 'react';
import { supabase } from '../supabase';
import { validatePasswordNotLeaked } from '../utils/passwordSecurity';

export default function InvitePassword({ inviteToken }: { inviteToken: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !supabase) return;
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get('password'));
    setBusy(true);
    setError('');
    try {
      if (password !== fields.get('repeat')) throw Error('Konfirmasi password berbeda.');
      const { data } = await supabase.auth.getSession();
      if (!inviteToken || data.session?.access_token !== inviteToken) {
        throw Error('Sesi undangan kedaluwarsa. Minta undangan baru.');
      }
      const warning = await validatePasswordNotLeaked(password, data.session.user.email, 12);
      if (warning) throw Error(warning);
      const result = await supabase.auth.updateUser({ password });
      if (result.error) throw result.error;
      window.location.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password belum tersimpan.');
      setBusy(false);
    }
  }

  return <main className="min-h-screen grid place-items-center bg-slate-950 text-white p-6">
    <form onSubmit={submit} className="grid gap-4 w-full max-w-sm">
      <h1 className="text-2xl font-bold">Aktifkan akun OFFLINE DIVISION WMS</h1>
      <label>Password baru (minimal 12 karakter)<input className="block w-full rounded bg-white text-black p-2" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
      <label>Ulangi password<input className="block w-full rounded bg-white text-black p-2" name="repeat" type="password" autoComplete="new-password" required /></label>
      {error && <p role="alert">{error}</p>}
      <button className="rounded bg-emerald-700 p-2" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan password dan masuk'}</button>
    </form>
  </main>;
}
