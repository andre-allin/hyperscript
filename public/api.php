<?php
// Hyperscript storage API: plain .md files in data/<user>/.
// Login: own form → signed cookie (no Basic Auth, so the app shell loads instantly).
// Users and bcrypt hashes live in the password file (htpasswd format, outside the web root).
//
// POST api.php?action=login    { user, password }    → sets cookie (the only action without login)
// POST api.php?action=logout
// GET  api.php?action=list                          → { files, user, admin }
// GET  api.php?action=get&name=x.md                 → { name, text, rev }
// POST api.php?action=save&name=x.md  { text, rev, force? } → { rev }   (409 if file changed meanwhile)
// POST api.php?action=rename&name=x.md { to }
// POST api.php?action=delete&name=x.md               (renamed to x.md.deleted, recoverable)
// GET  api.php?action=prelogin&user=x                → { kdf }  true = send a key derived from the password, not the password
// GET  api.php?action=keys                           → { keys }  wrapped data key
// GET  api.php?action=backup                         → { files: [{ name, text }] }  before encryption, incl. deleted files
// POST api.php?action=password { old, new, keys }    change own password / turn encryption on
// POST api.php?action=purge                          remove unencrypted backups once every script is encrypted
// POST api.php?action=adduser  { name }  (admin)     add user / reset password → { name, password }
//
// Scripts are encrypted in the browser (src/lib/vault.js); the server can't read them.
// data/<user>/.keys.json = the data key, wrapped by the password and by the recovery code.
// data/<user>/.reset = the admin reset the password, the user has to unlock the key again.
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const ADMIN = 'andre';

function out(array $data, int $code = 200): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function valid(string $name): bool {
    return (bool) preg_match('/^[\p{L}\p{N}_\- ][\p{L}\p{N}_\- .]*\.md$/u', $name) && strlen($name) <= 200;
}

function valid_user(string $u): bool {
    return (bool) preg_match('/^[a-z0-9_-]{2,32}$/', $u);
}

// --- password file (htpasswd, bcrypt) ---
function htpasswd_path(): string {
    return getenv('HS_HTPASSWD') ?: dirname(__DIR__) . '/.htpasswd-hyperscript';
}

function parse_htpasswd(string $text): array {
    $users = [];
    foreach (preg_split('/\r?\n/', $text) as $line) {
        if (str_contains($line, ':')) {
            [$u, $h] = explode(':', $line, 2);
            $users[$u] = $h;
        }
    }
    return $users;
}

function read_htpasswd(): array {
    return parse_htpasswd((string) @file_get_contents(htpasswd_path()));
}

// Run $fn(array &$users) on [user => hash] under an exclusive lock; writes back if changed.
// Written in place (not tmp + rename) so only the file itself has to be writable.
function with_htpasswd(callable $fn): mixed {
    $fh = @fopen(htpasswd_path(), 'c+');
    if (!$fh) out(['error' => 'Soubor s hesly nejde otevřít pro zápis (práva na hostingu?)'], 500);
    flock($fh, LOCK_EX);
    $users = parse_htpasswd((string) stream_get_contents($fh));
    $before = $users;
    $result = $fn($users);
    if ($users !== $before) {
        $text = '';
        foreach ($users as $u => $h) $text .= "$u:$h\n";
        ftruncate($fh, 0);
        rewind($fh);
        if (fwrite($fh, $text) !== strlen($text)) { flock($fh, LOCK_UN); out(['error' => 'Zápis hesla selhal'], 500); }
        fflush($fh);
    }
    flock($fh, LOCK_UN);
    fclose($fh);
    return $result;
}

// --- login cookie: "user|expiry|signature" ---
// The signature covers a fingerprint of the user's password hash, so changing the
// password logs out every other device.
const COOKIE = 'hs_auth';
const COOKIE_DAYS = 365;

function secret(string $base): string {
    $f = "$base/.secret"; // data/ is denied to the web by data/.htaccess
    $s = @file_get_contents($f);
    if (!$s || strlen($s) < 32) {
        $s = bin2hex(random_bytes(32));
        if (@file_put_contents($f, $s, LOCK_EX) === false) out(['error' => 'Nelze zapsat data/.secret'], 500);
    }
    return $s;
}

function sign(string $user, int $exp, string $hash, string $secret): string {
    return hash_hmac('sha256', "$user|$exp|" . sha1($hash), $secret);
}

function set_login_cookie(string $user, string $hash, string $secret): void {
    $exp = time() + COOKIE_DAYS * 86400;
    $value = rtrim(strtr(base64_encode("$user|$exp|" . sign($user, $exp, $hash, $secret)), '+/', '-_'), '=');
    setcookie(COOKIE, $value, cookie_opts($exp));
}

function cookie_opts(int $exp): array {
    $https = ($_SERVER['HTTPS'] ?? '') !== '' && ($_SERVER['HTTPS'] ?? '') !== 'off';
    $path = rtrim(dirname($_SERVER['SCRIPT_NAME'] ?? '/'), '/') . '/';
    return ['expires' => $exp, 'path' => $path, 'secure' => $https, 'httponly' => true, 'samesite' => 'Lax'];
}

// User name from a valid cookie, or ''.
function cookie_user(string $secret): string {
    $raw = base64_decode(strtr($_COOKIE[COOKIE] ?? '', '-_', '+/'), true);
    $parts = $raw === false ? [] : explode('|', $raw);
    if (count($parts) !== 3) return '';
    [$user, $exp, $sig] = $parts;
    if (!valid_user($user) || !ctype_digit($exp) || (int) $exp < time()) return '';
    $hash = read_htpasswd()[$user] ?? null;
    if ($hash === null || !hash_equals(sign($user, (int) $exp, $hash, $secret), $sig)) return '';
    return $user;
}

// First password to send to a new user, e.g. "k7fm-x2qa-9hpd".
function temp_password(): string {
    $abc = 'abcdefghjkmnpqrstuvwxyz23456789';
    $s = '';
    for ($i = 0; $i < 12; $i++) $s .= ($i && $i % 4 === 0 ? '-' : '') . $abc[random_int(0, strlen($abc) - 1)];
    return $s;
}

// Login attempts per user name: 20 in 15 minutes. Counted before the password is checked,
// so parallel guessing doesn't help. $ok = logged in, start over.
function attempt(string $base, string $name, bool $ok = false): bool {
    $fh = @fopen("$base/.attempts.json", 'c+');
    if (!$fh) out(['error' => 'Nelze zapsat data/.attempts.json'], 500);
    flock($fh, LOCK_EX);
    $all = json_decode((string) stream_get_contents($fh), true) ?: [];
    $all = array_filter($all, fn($a) => $a[1] > time() - 900);
    $n = ($all[$name][0] ?? 0) + 1;
    if ($ok) unset($all[$name]);
    elseif ($n <= 20) $all[$name] = [$n, $all[$name][1] ?? time()];
    ftruncate($fh, 0);
    rewind($fh);
    fwrite($fh, json_encode($all, JSON_FORCE_OBJECT));
    fclose($fh);
    return $n <= 20;
}

// --- encryption ---
const ENC_PREFIX = 'HSENC1:';

function read_keys(string $dir): ?array {
    $keys = json_decode((string) @file_get_contents("$dir/.keys.json"), true);
    return is_array($keys) ? $keys : null;
}

function valid_keys(mixed $k): bool {
    if (!is_array($k) || ($k['v'] ?? null) !== 1) return false;
    foreach (['id', 'password', 'recovery'] as $f) {
        if (!is_string($k[$f] ?? null) || $k[$f] === '' || strlen($k[$f]) > 500) return false;
    }
    return true;
}

function is_encrypted(string $file): bool {
    return file_get_contents($file, false, null, 0, strlen(ENC_PREFIX)) === ENC_PREFIX;
}

// Unencrypted files: scripts, or their backups / deleted / temporary versions
function plain_files(string $dir, string $pattern): array {
    return array_values(array_filter(glob("$dir/$pattern") ?: [], fn($f) => is_file($f) && !is_encrypted($f)));
}

function file_for(string $dir, string $name): string {
    if (!valid($name)) out(['error' => 'Invalid file name'], 400);
    return "$dir/$name";
}

function rev(string $file): ?string {
    return is_file($file) ? sha1_file($file) : null;
}

$base = getenv('HS_DATA') ?: __DIR__ . '/data';
if (!is_dir($base)) mkdir($base, 0755, true);
$secret = secret($base);

$action = $_GET['action'] ?? 'list';
$write = in_array($action, ['save', 'rename', 'delete', 'password', 'adduser', 'purge', 'login', 'logout'], true);

if ($write) {
    // Custom header → browsers must preflight cross-site requests, so other sites can't post here.
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_X_HYPERSCRIPT'] ?? '') !== '1') {
        out(['error' => 'Bad request'], 400);
    }
    $body = json_decode(file_get_contents('php://input') ?: '{}', true) ?? [];
}

if ($action === 'prelogin') {
    $name = (string) ($_GET['user'] ?? '');
    $plain = valid_user($name) && isset(read_htpasswd()[$name])
        && (read_keys("$base/$name") === null || is_file("$base/$name/.reset"));
    out(['kdf' => !$plain]); // unknown names look like encrypted accounts
}
if ($action === 'login') {
    $name = strtolower(trim((string) ($body['user'] ?? '')));
    if (valid_user($name) && !attempt($base, $name)) {
        out(['error' => 'Moc pokusů o přihlášení. Zkus to za 15 minut.'], 429);
    }
    $hash = valid_user($name) ? (read_htpasswd()[$name] ?? null) : null;
    if ($hash === null || !password_verify((string) ($body['password'] ?? ''), $hash)) {
        sleep(1); // slow down guessing
        out(['error' => 'Špatné jméno nebo heslo'], 401);
    }
    attempt($base, $name, true);
    set_login_cookie($name, $hash, $secret);
    out(['user' => $name]);
}
if ($action === 'logout') {
    setcookie(COOKIE, '', cookie_opts(1));
    out(['ok' => true]);
}

$user = (string) getenv('HS_USER') ?: cookie_user($secret); // HS_USER: local development
if (!valid_user($user)) out(['error' => 'Not logged in'], 401);
$admin = $user === ADMIN;

$dir = "$base/$user";
if (!is_dir($dir)) {
    mkdir($dir, 0755, true);
    // One-time move: before there were users, the admin's scripts lived directly in data/.
    if ($admin) {
        foreach (array_merge(glob("$base/*.md") ?: [], glob("$base/*.md.*") ?: []) as $f) {
            rename($f, "$dir/" . basename($f));
        }
    } else {
        @copy(__DIR__ . '/vitej.md', "$dir/Vítej.md"); // welcome script / tutorial
    }
}

$keys = read_keys($dir);

switch ($action) {
    case 'list':
        $files = [];
        foreach (glob("$dir/*.md") ?: [] as $f) {
            $files[] = ['name' => basename($f), 'mtime' => filemtime($f), 'size' => filesize($f)];
        }
        usort($files, fn($a, $b) => $b['mtime'] <=> $a['mtime']);
        if (!getenv('HS_USER')) set_login_cookie($user, read_htpasswd()[$user], $secret); // keep it valid for another year
        $enc = getenv('HS_USER') ? 'off' : ($keys === null ? 'setup' : (is_file("$dir/.reset") ? 'recover' : 'on'));
        out(['files' => $files, 'user' => $user, 'admin' => $admin, 'enc' => $enc, 'keyId' => $keys['id'] ?? null,
            'plain' => $enc === 'on' && plain_files($dir, '*.md*') !== []]);

    case 'keys':
        if ($keys === null) out(['error' => 'Not found'], 404);
        out(['keys' => $keys]);

    case 'backup':
        $files = [];
        foreach (array_merge(plain_files($dir, '*.md'), plain_files($dir, '*.md.deleted')) as $f) {
            $files[] = ['name' => basename($f), 'text' => file_get_contents($f)];
        }
        out(['files' => $files]);

    case 'purge':
        if ($keys === null || plain_files($dir, '*.md')) out(['error' => 'Některé scénáře ještě nejsou zašifrované'], 409);
        foreach (plain_files($dir, '*.md.*') as $f) unlink($f);
        out(['ok' => true]);

    case 'get':
        $file = file_for($dir, $_GET['name'] ?? '');
        if (!is_file($file)) out(['error' => 'Not found'], 404);
        out(['name' => basename($file), 'text' => file_get_contents($file), 'rev' => rev($file)]);

    case 'save':
        $file = file_for($dir, $_GET['name'] ?? '');
        if (!is_string($body['text'] ?? null)) out(['error' => 'Missing text'], 400);
        // Another user logged in meanwhile (other tab): never mix their scripts
        if (isset($body['user']) && $body['user'] !== $user) out(['error' => 'Not logged in'], 401);
        if ($keys !== null && !str_starts_with($body['text'], ENC_PREFIX)) {
            out(['error' => 'Scénáře jsou zašifrované, obnov stránku'], 400);
        }
        $current = rev($file);
        if (empty($body['force']) && $current !== ($body['rev'] ?? null)) {
            out(['error' => 'Changed on the server', 'rev' => $current], 409);
        }
        if ($current !== null) copy($file, "$file.bak");
        $tmp = "$file." . bin2hex(random_bytes(4)) . '.tmp';
        if (file_put_contents($tmp, $body['text'], LOCK_EX) === false || !rename($tmp, $file)) {
            @unlink($tmp);
            out(['error' => 'Write failed'], 500);
        }
        out(['rev' => sha1($body['text'])]);

    case 'rename':
        $file = file_for($dir, $_GET['name'] ?? '');
        $to = file_for($dir, (string) ($body['to'] ?? ''));
        if (!is_file($file)) out(['error' => 'Not found'], 404);
        if (file_exists($to)) out(['error' => 'File already exists'], 409);
        rename($file, $to);
        if (is_file("$file.bak")) rename("$file.bak", "$to.bak");
        out(['name' => basename($to)]);

    case 'delete':
        $file = file_for($dir, $_GET['name'] ?? '');
        if (!is_file($file)) out(['error' => 'Not found'], 404);
        rename($file, "$file.deleted");
        out(['ok' => true]);

    case 'password':
        $old = (string) ($body['old'] ?? '');
        $new = (string) ($body['new'] ?? '');
        $next = $body['keys'] ?? null;
        // `new` is a derived key (base64 of 32 bytes), the browser checks the password itself
        if (!valid_keys($next) || !preg_match('#^[A-Za-z0-9+/]{43}=$#', $new)) out(['error' => 'Obnov stránku a zkus to znovu'], 400);
        $ok = with_htpasswd(function (array &$users) use ($user, $old, $new, $next, $dir) {
            if (!isset($users[$user]) || !password_verify($old, $users[$user])) return false;
            // Read under the lock: a different data key would make the existing scripts unreadable
            $now = read_keys($dir);
            if ($now !== null && ($now['id'] !== $next['id'] || $now['recovery'] !== $next['recovery'])) {
                out(['error' => 'Šifrování už je zapnuté, obnov stránku'], 409);
            }
            $tmp = "$dir/.keys.json.tmp";
            if (file_put_contents($tmp, json_encode($next)) === false || !rename($tmp, "$dir/.keys.json")) {
                out(['error' => 'Zápis klíče selhal'], 500);
            }
            $users[$user] = password_hash($new, PASSWORD_BCRYPT);
            return true;
        });
        if (!$ok) out(['error' => 'Současné heslo nesedí'], 403);
        @unlink("$dir/.reset");
        set_login_cookie($user, read_htpasswd()[$user], $secret); // stay logged in here
        out(['ok' => true]);

    case 'adduser':
        if (!$admin) out(['error' => 'Jen pro admina'], 403);
        $name = strtolower(trim((string) ($body['name'] ?? '')));
        if (!valid_user($name)) out(['error' => 'Jméno: 2–32 znaků, jen malá písmena bez diakritiky, číslice, - a _'], 400);
        if ($name === $user) out(['error' => 'Své heslo si změň přes „Změnit heslo“'], 400);
        $password = temp_password();
        $existed = with_htpasswd(function (array &$users) use ($name, $password) {
            $existed = isset($users[$name]);
            $users[$name] = password_hash($password, PASSWORD_BCRYPT);
            return $existed;
        });
        $theirs = "$base/$name";
        // A removed user's folder must not be inherited by a new one of the same name
        if (!$existed && is_dir($theirs)) rename($theirs, "$theirs.removed-" . date('Ymd-His'));
        if ($existed && is_file("$theirs/.keys.json")) touch("$theirs/.reset");
        out(['name' => $name, 'password' => $password, 'reset' => $existed]);

    default:
        out(['error' => 'Unknown action'], 400);
}
