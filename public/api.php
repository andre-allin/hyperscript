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
// POST api.php?action=password { old, new }          change own password
// POST api.php?action=adduser  { name }  (admin)     add user / reset password → { name, password }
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

// Easy first password to send to a new user, e.g. "kafe-4821".
function easy_password(): string {
    $words = ['kafe', 'mrak', 'lampa', 'tuzka', 'kocka', 'vlak', 'drak', 'les', 'most', 'hvezda', 'pero', 'okno'];
    return $words[random_int(0, count($words) - 1)] . '-' . random_int(1000, 9999);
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
$write = in_array($action, ['save', 'rename', 'delete', 'password', 'adduser', 'login', 'logout'], true);

if ($write) {
    // Custom header → browsers must preflight cross-site requests, so other sites can't post here.
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_X_HYPERSCRIPT'] ?? '') !== '1') {
        out(['error' => 'Bad request'], 400);
    }
    $body = json_decode(file_get_contents('php://input') ?: '{}', true) ?? [];
}

if ($action === 'login') {
    $name = strtolower(trim((string) ($body['user'] ?? '')));
    $hash = valid_user($name) ? (read_htpasswd()[$name] ?? null) : null;
    if ($hash === null || !password_verify((string) ($body['password'] ?? ''), $hash)) {
        sleep(1); // slow down guessing
        out(['error' => 'Špatné jméno nebo heslo'], 401);
    }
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

switch ($action) {
    case 'list':
        $files = [];
        foreach (glob("$dir/*.md") ?: [] as $f) {
            $files[] = ['name' => basename($f), 'mtime' => filemtime($f), 'size' => filesize($f)];
        }
        usort($files, fn($a, $b) => $b['mtime'] <=> $a['mtime']);
        if (!getenv('HS_USER')) set_login_cookie($user, read_htpasswd()[$user], $secret); // keep it valid for another year
        out(['files' => $files, 'user' => $user, 'admin' => $admin]);

    case 'get':
        $file = file_for($dir, $_GET['name'] ?? '');
        if (!is_file($file)) out(['error' => 'Not found'], 404);
        out(['name' => basename($file), 'text' => file_get_contents($file), 'rev' => rev($file)]);

    case 'save':
        $file = file_for($dir, $_GET['name'] ?? '');
        $current = rev($file);
        if (empty($body['force']) && $current !== ($body['rev'] ?? null)) {
            out(['error' => 'Changed on the server', 'rev' => $current], 409);
        }
        if (!is_string($body['text'] ?? null)) out(['error' => 'Missing text'], 400);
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
        if (mb_strlen($new) < 8) out(['error' => 'Nové heslo musí mít aspoň 8 znaků'], 400);
        if (str_contains($new, "\n") || str_contains($new, ':')) out(['error' => 'Heslo nesmí obsahovat dvojtečku'], 400);
        $ok = with_htpasswd(function (array &$users) use ($user, $old, $new) {
            if (!isset($users[$user]) || !password_verify($old, $users[$user])) return false;
            $users[$user] = password_hash($new, PASSWORD_BCRYPT);
            return true;
        });
        if (!$ok) out(['error' => 'Současné heslo nesedí'], 403);
        set_login_cookie($user, read_htpasswd()[$user], $secret); // stay logged in here
        out(['ok' => true]);

    case 'adduser':
        if (!$admin) out(['error' => 'Jen pro admina'], 403);
        $name = strtolower(trim((string) ($body['name'] ?? '')));
        if (!valid_user($name)) out(['error' => 'Jméno: 2–32 znaků, jen malá písmena bez diakritiky, číslice, - a _'], 400);
        if ($name === $user) out(['error' => 'Své heslo si změň přes „Změnit heslo“'], 400);
        $password = easy_password();
        $existed = with_htpasswd(function (array &$users) use ($name, $password) {
            $existed = isset($users[$name]);
            $users[$name] = password_hash($password, PASSWORD_BCRYPT);
            return $existed;
        });
        out(['name' => $name, 'password' => $password, 'reset' => $existed]);

    default:
        out(['error' => 'Unknown action'], 400);
}
