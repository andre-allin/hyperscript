<?php
// Hyperscript storage API: plain .md files in data/<user>/.
// Login is HTTP Basic Auth (.htaccess); this file only reads who is logged in
// and manages the password file (change own password, admin adds users).
//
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

// Who passed Basic Auth. Depending on how the hosting runs PHP it arrives in one of these;
// the Authorization header is the fallback (.htaccess copies it into the environment).
function current_user(): string {
    foreach (['REMOTE_USER', 'REDIRECT_REMOTE_USER', 'PHP_AUTH_USER'] as $k) {
        if (!empty($_SERVER[$k])) return (string) $_SERVER[$k];
    }
    foreach (['HTTP_AUTHORIZATION', 'REDIRECT_HTTP_AUTHORIZATION'] as $k) {
        if (preg_match('/^Basic\s+(\S+)/i', $_SERVER[$k] ?? '', $m)) {
            return explode(':', (string) base64_decode($m[1]), 2)[0];
        }
    }
    return (string) getenv('HS_USER'); // local development (no Basic Auth)
}

// --- password file (htpasswd, bcrypt) ---
function htpasswd_path(): string {
    return getenv('HS_HTPASSWD') ?: dirname(__DIR__) . '/.htpasswd-hyperscript';
}

// Run $fn(array &$users) on [user => hash] under an exclusive lock; writes back if changed.
// Written in place (not tmp + rename) so only the file itself has to be writable.
function with_htpasswd(callable $fn): mixed {
    $fh = @fopen(htpasswd_path(), 'c+');
    if (!$fh) out(['error' => 'Soubor s hesly nejde otevřít pro zápis (práva na hostingu?)'], 500);
    flock($fh, LOCK_EX);
    $users = [];
    foreach (preg_split('/\r?\n/', (string) stream_get_contents($fh)) as $line) {
        if (str_contains($line, ':')) {
            [$u, $h] = explode(':', $line, 2);
            $users[$u] = $h;
        }
    }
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

$user = current_user();
if (!valid_user($user)) out(['error' => 'Not logged in'], 401);
$admin = $user === ADMIN;

$base = getenv('HS_DATA') ?: __DIR__ . '/data';
$dir = "$base/$user";
if (!is_dir($dir)) {
    mkdir($dir, 0755, true);
    // One-time move: before there were users, the admin's scripts lived directly in data/.
    if ($admin) {
        foreach (array_merge(glob("$base/*.md") ?: [], glob("$base/*.md.*") ?: []) as $f) {
            rename($f, "$dir/" . basename($f));
        }
    }
}

$action = $_GET['action'] ?? 'list';
$write = in_array($action, ['save', 'rename', 'delete', 'password', 'adduser'], true);

if ($write) {
    // Custom header → browsers must preflight cross-site requests, so other sites can't post here.
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_X_HYPERSCRIPT'] ?? '') !== '1') {
        out(['error' => 'Bad request'], 400);
    }
    $body = json_decode(file_get_contents('php://input') ?: '{}', true) ?? [];
}

switch ($action) {
    case 'list':
        $files = [];
        foreach (glob("$dir/*.md") ?: [] as $f) {
            $files[] = ['name' => basename($f), 'mtime' => filemtime($f), 'size' => filesize($f)];
        }
        usort($files, fn($a, $b) => $b['mtime'] <=> $a['mtime']);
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
