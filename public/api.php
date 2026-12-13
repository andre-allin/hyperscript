<?php
// Hyperscript storage API: plain .md files in data/.
// Protect the whole site with HTTP Basic Auth (.htaccess) — this file has no auth of its own.
//
// GET  api.php?action=list
// GET  api.php?action=get&name=x.md                 → { name, text, rev }
// POST api.php?action=save&name=x.md  { text, rev, force? } → { rev }   (409 if file changed meanwhile)
// POST api.php?action=rename&name=x.md { to }
// POST api.php?action=delete&name=x.md               (renamed to x.md.deleted, recoverable)
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$dir = getenv('HS_DATA') ?: __DIR__ . '/data';
if (!is_dir($dir)) mkdir($dir, 0755, true);

function out(array $data, int $code = 200): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function valid(string $name): bool {
    return (bool) preg_match('/^[\p{L}\p{N}_\- ][\p{L}\p{N}_\- .]*\.md$/u', $name) && strlen($name) <= 200;
}

function file_for(string $dir, string $name): string {
    if (!valid($name)) out(['error' => 'Invalid file name'], 400);
    return "$dir/$name";
}

function rev(string $file): ?string {
    return is_file($file) ? sha1_file($file) : null;
}

$action = $_GET['action'] ?? 'list';
$write = in_array($action, ['save', 'rename', 'delete'], true);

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
        out(['files' => $files]);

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

    default:
        out(['error' => 'Unknown action'], 400);
}
