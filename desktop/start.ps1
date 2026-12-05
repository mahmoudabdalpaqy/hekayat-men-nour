param([switch]$Demo)
# Hekayat Men Nour: one-click start for Windows. Everything stays on this PC. Free tools only.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$rt = Join-Path $root 'runtime'
New-Item -ItemType Directory -Force -Path $rt | Out-Null
$NodeVer = 'v24.22.3'
$NodeSha = @{
  'x64'   = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'
  'arm64' = 'b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14'
}
$nodeArch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$port = 3000

function Say($m) { Write-Host $m }

# Unzip helper: Expand-Archive where PowerShell has it, otherwise .NET. No admin either way.
function Expand-Zip($zip, $dest) {
  try { Expand-Archive -Path $zip -DestinationPath $dest -Force -ErrorAction Stop; return } catch { }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $tmp = Join-Path $rt ('unzip-' + [guid]::NewGuid().ToString('N'))
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Get-ChildItem $tmp | ForEach-Object { Move-Item $_.FullName (Join-Path $dest $_.Name) -Force }
  Remove-Item $tmp -Recurse -Force
}

# 1) Portable Node (no install, no admin)
$nodeDir = Join-Path $rt "node-$NodeVer-win-$nodeArch"
$node = Join-Path $nodeDir 'node.exe'
if (-not (Test-Path $node)) {
  Say 'First run: downloading Node.js (about 38 MB)...'
  $zip = Join-Path $rt 'node.zip'
  $file = "node-$NodeVer-win-$nodeArch.zip"
  $ok = $false
  foreach ($u in @("https://nodejs.org/dist/$NodeVer/$file", "https://registry.npmmirror.com/-/binary/node/$NodeVer/$file")) {
    try { Invoke-WebRequest $u -OutFile $zip -UseBasicParsing -ErrorAction Stop; $ok = $true; break }
    catch { Say 'That download did not work, trying another copy...' }
  }
  if (-not $ok) { throw 'Could not download Node.js. Check the internet and run again.' }
  $h = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($h -ne $NodeSha[$nodeArch]) { Remove-Item $zip -Force; throw 'The Node.js download failed the checksum check. Try again.' }
  Expand-Zip $zip $rt
  Remove-Item $zip -Force
}

# 2) Portable ffmpeg + ffprobe (video export and audio-file checks). Optional: the app runs without them.
#    Every download is pinned to a versioned URL and a SHA-256; a file that does not match is deleted, never used.
#    Keep these pins in sync with start.sh (scripts/check-provision-pins.mjs checks that they match).
$FfTag = 'b6.1.1'
$FfBase = "https://github.com/eugeneware/ffmpeg-static/releases/download/$FfTag"
$FfSha = @{
  'ffmpeg-win32-x64.gz'  = '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77'
  'ffprobe-win32-x64.gz' = 'f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d'
}

# Expand-Gzip <gz> <out>: plain .NET, so it works without any extra tool on the machine.
function Expand-Gzip($gz, $out) {
  $in = [IO.File]::OpenRead($gz)
  try {
    $gs = New-Object IO.Compression.GzipStream($in, [IO.Compression.CompressionMode]::Decompress)
    try {
      $o = [IO.File]::Create($out)
      try { $gs.CopyTo($o) } finally { $o.Dispose() }
    } finally { $gs.Dispose() }
  } finally { $in.Dispose() }
}

# Get-Pinned <asset> <out>: download one pinned asset and refuse it unless the SHA-256 matches.
function Get-Pinned($asset, $out) {
  if (-not $FfSha.ContainsKey($asset)) { Say "No pinned copy of $asset for this platform, so it is not installed."; return $false }
  try { Invoke-WebRequest "$FfBase/$asset" -OutFile $out -UseBasicParsing -ErrorAction Stop } catch { return $false }
  $got = (Get-FileHash $out -Algorithm SHA256).Hash.ToLower()
  if ($got -ne $FfSha[$asset]) {
    Remove-Item $out -Force -ErrorAction SilentlyContinue
    Say "The $asset download did not match its pinned SHA-256 and was deleted."
    return $false
  }
  return $true
}

$ffDir = Join-Path $rt 'ffmpeg'
$ffExe = Join-Path $ffDir 'bin\ffmpeg.exe'
$fpExe = Join-Path $ffDir 'bin\ffprobe.exe'
if (-not $Demo -and -not (Test-Path $ffExe)) {
  Say 'First run: downloading ffmpeg and ffprobe (about 60 MB, one time)...'
  New-Item -ItemType Directory -Force -Path (Join-Path $ffDir 'bin') | Out-Null
  $gz = Join-Path $rt 'ffmpeg.gz'
  $pz = Join-Path $rt 'ffprobe.gz'
  $ok = $false
  try {
    if ((Get-Pinned 'ffmpeg-win32-x64.gz' $gz) -and (Get-Pinned 'ffprobe-win32-x64.gz' $pz)) {
      Expand-Gzip $gz $ffExe
      Expand-Gzip $pz $fpExe
      $ok = ((Test-Path $ffExe) -and (Test-Path $fpExe))
    }
  } catch { $ok = $false }
  Remove-Item $gz, $pz -Force -ErrorAction SilentlyContinue
  if (-not $ok) {
    if (Test-Path $ffDir) { Remove-Item $ffDir -Recurse -Force -ErrorAction SilentlyContinue }
    Say 'Note: ffmpeg could not be installed. The app still runs; video export and audio-file checks stay off until it is there.'
  }
}
$env:Path = "$nodeDir;$(Join-Path $ffDir 'bin');$env:Path"

# 2b) Arabic caption font for burned-in captions (Noto Sans Arabic, free). Optional, pinned like ffmpeg.
$fontUrl = 'https://github.com/notofonts/arabic/releases/download/NotoSansArabic-v2.013/NotoSansArabic-v2.013.zip'
$fontSha = '1301aceaea84c501cf2e6dcfb3182e2328c8eae5725817fcb239672bda7154f1'
$fontDir = Join-Path $rt 'fonts'
$fontFile = Join-Path $fontDir 'NotoSansArabic-Regular.ttf'
if (-not (Test-Path $fontFile)) {
  try {
    Say 'First run: downloading the Arabic caption font (about 18 MB)...'
    $fz = Join-Path $rt 'font.zip'
    Invoke-WebRequest $fontUrl -OutFile $fz -UseBasicParsing -ErrorAction Stop
    if ((Get-FileHash $fz -Algorithm SHA256).Hash.ToLower() -ne $fontSha) {
      Remove-Item $fz -Force
      Say 'The Arabic font download did not match its pinned SHA-256 and was deleted.'
    } else {
      $ftmp = Join-Path $rt 'font-tmp'
      if (Test-Path $ftmp) { Remove-Item $ftmp -Recurse -Force }
      Expand-Zip $fz $ftmp
      New-Item -ItemType Directory -Force -Path $fontDir | Out-Null
      Get-ChildItem $ftmp -Recurse -Filter 'NotoSansArabic-*.ttf' |
        Where-Object { $_.Name -in @('NotoSansArabic-Regular.ttf', 'NotoSansArabic-Bold.ttf') } |
        ForEach-Object { Copy-Item $_.FullName -Destination $fontDir -Force }
      Remove-Item $ftmp -Recurse -Force
      Remove-Item $fz -Force
    }
  } catch { Say 'Note: the Arabic caption font could not be downloaded; burned-in captions will use a Windows font instead.' }
}
if (Test-Path $fontFile) { $env:CAPTION_FONTS_DIR = $fontDir }

# 3) Dependencies (first run only, needs internet). Local embeddings run on the CPU, so the CUDA build of
#    onnxruntime (hundreds of MB) is skipped: smaller download, no GPU needed.
$env:ONNXRUNTIME_NODE_INSTALL_CUDA = 'skip'
if (-not (Test-Path (Join-Path $root 'node_modules\.hekayat-ok'))) {
  Say 'First run: installing the app libraries (a few minutes)...'
  & (Join-Path $nodeDir 'npm.cmd') ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed. Check the internet and run again.' }
  New-Item -ItemType File -Force -Path (Join-Path $root 'node_modules\.hekayat-ok') | Out-Null
}

# 3b) Build the UI if this copy has no prebuilt one (fresh git clone). First run only, takes a few minutes.
$uiIndex = if ($Demo) { 'dist-demo\index.html' } else { 'dist\index.html' }
if (-not (Test-Path (Join-Path $root $uiIndex))) {
  Say 'First run: building the app screens (a few minutes)...'
  & (Join-Path $nodeDir 'npm.cmd') ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed. Check the internet and run again.' }
  & (Join-Path $nodeDir 'npm.cmd') run $(if ($Demo) { 'build:demo' } else { 'build' })
  if ($LASTEXITCODE -ne 0) { throw 'Building the app screens failed.' }
}

# Arabic dialogs (a Windows window, so Arabic shows correctly). Falls back to the console in English if that fails.
function Ask-Gemini-Key {
  try {
    Add-Type -AssemblyName Microsoft.VisualBasic
    Add-Type -AssemblyName System.Windows.Forms
    $msg = "الصق مفتاح Gemini هنا (من aistudio.google.com ثم Get API key). المفتاح يتحفظ على جهازك فقط. من غير المفتاح كتابة القصص بالذكاء الاصطناعي لن تعمل."
    $k = [Microsoft.VisualBasic.Interaction]::InputBox($msg, 'حكايات من نور', '')
    if (-not $k.Trim()) {
      [void][System.Windows.Forms.MessageBox]::Show("لم تدخل مفتاح Gemini. التطبيق هيفتح، لكن إنشاء القصص بالذكاء الاصطناعي مش هيشتغل. هنسألك تاني في المرة الجاية.", 'حكايات من نور', 'OK', 'Warning')
    }
    return $k.Trim()
  } catch {
    $k = Read-Host 'Paste your Gemini API key (from aistudio.google.com) and press Enter. Without it AI story writing will NOT work'
    return $k.Trim()
  }
}

# 4) Local settings (.env stays on this PC only; never share it)
$envFile = Join-Path $root '.env'
if ($Demo) { $env:DEMO_MODE='1'; $env:NODE_ENV='development'; $env:EMBEDDING_PROVIDER='none'; $env:HOST='127.0.0.1'; $env:PORT='3100'; $port=3100 }
elseif (-not (Test-Path $envFile)) {
  Say ''
  Say 'One-time setup. The values you type are saved only in the file .env on this PC.'
  $key = Ask-Gemini-Key
  $sa = Read-Host 'Path to the Firebase service-account .json file (press Enter to skip; story approval will not work without it)'
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = [BitConverter]::ToString($bytes).Replace('-', '').ToLower()
  $lines = @(
    'NODE_ENV=production',
    'HOST=127.0.0.1',
    "PORT=$port",
    "GEMINI_API_KEY=$key",
    "IMAGE_APPROVAL_SECRET=$secret",
    'EMBEDDING_PROVIDER=local'
  )
  if ($sa -and (Test-Path $sa.Trim('"'))) { $lines += "GOOGLE_APPLICATION_CREDENTIALS=$($sa.Trim('"'))" }
  [IO.File]::WriteAllLines($envFile, $lines)
  $justCreated = $true
}

if (-not $Demo -and -not $justCreated -and (Test-Path $envFile)) {
  $cur = Get-Content $envFile
  if (-not ($cur | Where-Object { $_ -match '^GEMINI_API_KEY=\S' })) {
    $k2 = Ask-Gemini-Key
    if ($k2) { $cur = @($cur | Where-Object { $_ -notmatch '^GEMINI_API_KEY=' }) + "GEMINI_API_KEY=$k2"; [IO.File]::WriteAllLines($envFile, $cur) }
  }
}

# 5) Desktop shortcut (once)
$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Hekayat Men Nour.lnk'
if (-not $Demo -and -not (Test-Path $lnk)) {
  try {
    $w = New-Object -ComObject WScript.Shell
    $s = $w.CreateShortcut($lnk)
    $s.TargetPath = Join-Path $root 'Start-Hekayat.bat'
    $s.WorkingDirectory = $root
    $s.Save()
  } catch { }
}

# 6) Start the server if it is not already running
$url = "http://127.0.0.1:$port"
function Up { try { (Invoke-WebRequest "$url/healthz" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }
$proc = $null
if (-not (Up)) {
  $log = Join-Path $root 'hekayat.log'
  $proc = Start-Process -FilePath $node -ArgumentList @('node_modules\tsx\dist\cli.mjs', 'server.ts') -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError (Join-Path $root 'hekayat.err.log')
  Say 'Starting the app...'
  $ok = $false
  for ($i = 0; $i -lt 90; $i++) { if (Up) { $ok = $true; break }; Start-Sleep -Seconds 1 }
  if (-not $ok) { throw "The app did not start. Open hekayat.err.log in this folder and send it to support." }
}

# 7) Open as an app window (Edge or Chrome)
$browsers = @(
  "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles (x86)\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
)
$b = $browsers | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($b) {
  $profile = Join-Path $root 'runtime\browser-profile'
  $bp = Start-Process -FilePath $b -ArgumentList @("--app=$url", "--user-data-dir=$profile") -PassThru
  Say 'The app is open. Close its window to stop.'
  if ($proc) { Wait-Process -Id $bp.Id -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2
    # the app window may hand off to an existing process; stop the server only when no window of this profile remains
    $left = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*browser-profile*" }
    if (-not $left) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    else { Say 'Window still open; the server keeps running until you close it.'; $left | ForEach-Object { Wait-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }; Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  }
} else {
  Start-Process $url
  Say "Opened in your browser at $url. Close this window to stop the app."
  if ($proc) { Wait-Process -Id $proc.Id }
}
