// Internal synthetic probe. Its SQL/PHC output goes only to a private pipe.
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const { hash, verify } = createRequire(new URL('../../apps/api/package.json', import.meta.url))('@node-rs/argon2')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
// Meets the private policy by construction (10–50, upper/lower/digit/symbol).
const passphrase = () => 'Aa1!' + randomBytes(24).toString('base64url')
const check = (condition) => { if (!condition) throw new Error('private fixture assertion failed') }
const stdin = () => readFileSync(0, 'utf8').trim()
const write = (file, data) => writeFileSync(file, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
const load = (file) => JSON.parse(readFileSync(file, 'utf8'))
const mode = (path) => lstatSync(path).mode & 0o777

async function main(action, work, scenario) {
  check(!process.stdout.isTTY && mode(work) === 0o700)
  const oracle = join(work, 'probe.json') // Not part of the recovery artifact.
  const backup = join(work, 'backup')
  if (action === 'seed') {
    const id = randomUUID(), role = randomUUID(), password = passphrase()
    const phc = await hash(password, {algorithm: 2, version: 1, memoryCost: 65536,
      timeCost: 3, parallelism: 1, outputLen: 32, salt: randomBytes(16)})
    write(oracle, {id, role, password, fingerprint: digest(phc), session: digest(secret()), reset: digest(secret())})
    // No operator input; values are UUID, base64url or a native PHC string.
    console.log(`
      GRANT crm_credential_writer TO crm_auth_runtime;
      GRANT crm_enrollment_operator TO crm_auth_operator;
      INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ('${id}','restore@example.invalid',now());
      INSERT INTO auth.identities VALUES ('${id}','email');
      INSERT INTO public.roles(id,key,name) VALUES ('${role}','restore_reader','Restore reader');
      INSERT INTO public.role_permissions(role_id,permission_key) VALUES ('${role}','conversation.read');
      UPDATE public.profiles SET role_key='restore_reader' WHERE id='${id}';
      SET ROLE crm_auth_operator;
      SELECT crm_identity.operator_password('${id}','${phc}','enroll');`)
    return
  }
  const { id, role, password, fingerprint, session, reset } = load(oracle)
  switch (action) {
    case 'active':
      console.log(`INSERT INTO crm_identity.sessions SELECT '${session}',id,version,now()+interval '1 hour'
        FROM crm_identity.users WHERE id='${id}';
        SELECT crm_identity.issue_reset('restore@example.invalid','${reset}');
        DO $$ BEGIN IF NOT EXISTS (SELECT FROM crm_identity.users u JOIN crm_identity.sessions s
          ON u.id=s.user_id AND u.version=s.version WHERE s.digest='${session}' AND s.expires_at>now()
          AND u.reset_digest='${reset}' AND u.reset_expires_at>now()) THEN RAISE EXCEPTION 'Missing active fixture'; END IF; END $$;`)
      return
    case 'seal':
    case 'check': {
      const manifest = join(backup, 'sha256.json')
      const sums = {}
      const files = ['crm.dump', 'users.copy']
      if (scenario === 'pilot') files.push('pilot-anchors.copy')
      for (const name of files) {
        const path = join(backup, name)
        check(lstatSync(path).isFile() && mode(path) === 0o600)
        const bytes = readFileSync(path)
        check(bytes.length > 0)
        sums[name] = digest(bytes)
      }
      check(mode(backup) === 0o700)
      if (action === 'seal') write(manifest, sums)
      check(lstatSync(manifest).isFile() && mode(manifest) === 0o600)
      check(readdirSync(backup).sort().join() === [...files, 'sha256.json'].sort().join())
      check(JSON.stringify(load(manifest)) === JSON.stringify(sums))
      const rows = readFileSync(join(backup, 'users.copy'), 'utf8')
      check(![session, reset, password].some(value => rows.includes(value)))
      return
    }
    case 'identity':
      console.log(`SELECT p.role_key='restore_reader' AND r.id='${role}'
        AND public.resolve_permissions(p.id)=ARRAY['conversation.read']
        FROM public.profiles p JOIN public.roles r ON r.key=p.role_key WHERE p.id='${id}';`)
      return
    case 'lookup':
      console.log(`SELECT u.password_hash FROM crm_identity.users u JOIN crm_identity.active_profiles p USING(id)
        WHERE u.id='${id}' AND u.email='restore@example.invalid';`)
      return
    case 'fk': {
      const pilot = scenario === 'pilot'
      console.log(`SELECT EXISTS (SELECT FROM pg_constraint WHERE contype='f' AND convalidated
        AND conrelid='public.profiles'::regclass AND confrelid='${pilot ? 'auth.users' : 'crm_identity.users'}'::regclass
        AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.profiles'::regclass AND attname='id')])
        AND (SELECT count(*) FROM auth.users)=${pilot ? 2 : 0}
        AND (SELECT count(*) FROM public.profiles)=${pilot ? 2 : 1}
        AND (SELECT count(*) FROM crm_identity.users)=1;`)
      return
    }
    case 'verify-phc': {
      const phc = stdin()
      check(digest(phc) === fingerprint && await verify(phc, password) && !(await verify(phc, secret())))
      return
    }
    case 'expired':
      console.log(`SELECT NOT EXISTS(SELECT FROM crm_identity.sessions)
        AND NOT EXISTS(SELECT FROM crm_identity.users WHERE reset_digest IS NOT NULL OR reset_expires_at IS NOT NULL)
        AND NOT crm_identity.consume_reset('${reset}',(SELECT password_hash FROM crm_identity.users WHERE id='${id}'));`)
      return
    case 'fresh': {
      const fresh = digest(secret())
      console.log(`INSERT INTO crm_identity.sessions SELECT '${fresh}',u.id,u.version,now()+interval '1 hour'
        FROM crm_identity.users u JOIN crm_identity.active_profiles p USING(id) WHERE u.id='${id}';
        SELECT u.id='${id}' FROM crm_identity.sessions s JOIN crm_identity.users u ON s.user_id=u.id AND s.version=u.version
        JOIN crm_identity.active_profiles p ON p.id=u.id WHERE s.digest='${fresh}' AND s.expires_at>now();`)
      return
    }
    case 'expect-true': return check(stdin() === 't')
    default: throw new Error('unknown fixture step')
  }
}

main(...process.argv.slice(2)).catch(() => { console.error('Private fixture check failed.'); process.exitCode = 1 })
