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
$NodeSha = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f'
$port = 3000

function Say($m) { Write-Host $m }

# 1) Portable Node (no install, no admin)
$nodeDir = Join-Path $rt "node-$NodeVer-win-x64"
$node = Join-Path $nodeDir 'node.exe'
if (-not (Test-Path $node)) {
  Say 'First run: downloading Node.js (about 38 MB)...'
  $zip = Join-Path $rt 'node.zip'
  Invoke-WebRequest "https://nodejs.org/dist/$NodeVer/node-$NodeVer-win-x64.zip" -OutFile $zip
  $h = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($h -ne $NodeSha) { Remove-Item $zip; throw 'Node download failed the checksum check. Try again.' }
  Expand-Archive $zip -DestinationPath $rt -Force
  Remove-Item $zip
}

# 2) Portable ffmpeg (needed for video export and image checks)
$ffDir = Join-Path $rt 'ffmpeg'
if (-not $Demo -and -not (Test-Path (Join-Path $ffDir 'bin\ffmpeg.exe'))) {
  Say 'First run: downloading ffmpeg (about 120 MB, one time)...'
  $zip = Join-Path $rt 'ffmpeg.zip'
  Invoke-WebRequest 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip
  $tmp = Join-Path $rt 'ffmpeg-tmp'
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
  Expand-Archive $zip -DestinationPath $tmp -Force
  $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
  if (Test-Path $ffDir) { Remove-Item $ffDir -Recurse -Force }
  Move-Item $inner.FullName $ffDir
  Remove-Item $tmp -Recurse -Force
  Remove-Item $zip
}
$env:Path = "$nodeDir;$(Join-Path $ffDir 'bin');$env:Path"

# 3) Dependencies (first run only, needs internet)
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
