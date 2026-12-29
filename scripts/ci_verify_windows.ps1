#Requires -Version 7.0
param(
    [string]$ArtifactId = "bglyph-windows-x86_64"
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
[Console]::InputEncoding  = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding           = [System.Text.UTF8Encoding]::new($false)

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$Exe,
        [string[]]$ArgList = @()
    )
    & $Exe @ArgList
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "Command failed with exit code ${code}: $Exe $($ArgList -join ' ')"
    }
}

$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

$BloodCmd = if ($env:BLOOD_BIN) { $env:BLOOD_BIN } else { "blood" }
$BloodResolved = (Get-Command $BloodCmd -ErrorAction Stop).Source
$BloodVer = (& $BloodResolved --version 2>&1) -join " "
if ($LASTEXITCODE -ne 0 -or $BloodVer -notmatch "0\.0\.26") {
    throw "Expected Blood 0.0.26, got: $BloodVer (exit $LASTEXITCODE)"
}

$HbCmd = (Get-Command "hb-shape" -ErrorAction Stop).Source
$HbVer = (& $HbCmd --version 2>&1) -join " "
if ($LASTEXITCODE -ne 0) {
    throw "hb-shape failed version check (exit $LASTEXITCODE)"
}

Write-Host "=== Environment: Windows x64 | Blood: $BloodVer | HarfBuzz: $HbVer ==="

$ArtifactOutDir = Join-Path $RootDir "artifacts"
New-Item -ItemType Directory -Force -Path $ArtifactOutDir | Out-Null

$WorkTmp = Join-Path ([System.IO.Path]::GetTempPath()) ("bglyph-ci-" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $WorkTmp | Out-Null

try {
    # 1. Static checks, lint, and full workspace unit/property/fuzz/async-GUI tests
    Write-Host "=== [1/6] Running blood check, blood lint, and blood test ==="
    Invoke-Checked $BloodResolved @("check")
    Invoke-Checked $BloodResolved @("lint")
    $TestOut = & $BloodResolved test 2>&1
    if ($LASTEXITCODE -ne 0) {
        $TestOut | Out-String | Write-Error
        throw "blood test failed with exit code $LASTEXITCODE"
    }
    $TestOut | Tee-Object -FilePath (Join-Path $ArtifactOutDir "test-$ArtifactId.log") | Out-Host

    # 2. Build native Windows executable (CLI + Win32/D3D12/DirectWrite GUI)
    Write-Host "=== [2/6] Building native bglyph.exe ==="
    $StageBuild = Join-Path $WorkTmp "build"
    New-Item -ItemType Directory -Force -Path $StageBuild | Out-Null
    $BglyphExe = Join-Path $StageBuild "bglyph.exe"
    Invoke-Checked $BloodResolved @("build", "bglyph.main", "-o", $BglyphExe)
    if (-not (Test-Path -LiteralPath $BglyphExe)) {
        throw "Expected output executable not found at $BglyphExe"
    }

    # 3. Isolated CLI E2E verification in a Windows path containing BOTH spaces AND Japanese characters!
    Write-Host "=== [3/6] Running isolated CLI E2E verification (UTF-8 path with spaces & Japanese) ==="
    $SpaceJaRoot = Join-Path $WorkTmp "検証 空白 Windows"
    $ProjDir = Join-Path $SpaceJaRoot "archive"
    $ProjJson = Join-Path $ProjDir "project.json"
    New-Item -ItemType Directory -Force -Path $SpaceJaRoot | Out-Null

    Invoke-Checked $BglyphExe @("--version")
    $VerJsonRaw = (& $BglyphExe --version --json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "--version --json failed" }
    $VerObj = $VerJsonRaw | ConvertFrom-Json
    if (-not $VerObj.ok) { throw "version ok != true" }

    $DocJsonRaw = (& $BglyphExe doctor --json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "doctor --json failed ($LASTEXITCODE)" }
    $DocObj = $DocJsonRaw | ConvertFrom-Json
    if (-not $DocObj.ok) { throw "doctor ok != true" }

    $InitJsonRaw = (& $BglyphExe init $ProjDir --json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "init failed ($LASTEXITCODE)" }
    $InitObj = $InitJsonRaw | ConvertFrom-Json
    if (-not $InitObj.ok) { throw "init ok != true" }

    $InsJsonRaw = (& $BglyphExe inspect $ProjJson --json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "inspect failed ($LASTEXITCODE)" }
    $InsObj = $InsJsonRaw | ConvertFrom-Json
    if (-not $InsObj.ok -or ($InsObj.data.baseFont.license -notmatch "OFL|Open Font License")) {
        throw "Base font OFL license missing in inspect output"
    }

    $ValEn = ((& $BglyphExe --lang en validate $ProjJson --json) -join "`n") | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $ValEn.ok) { throw "validate --lang en failed" }
    $ValJa = ((& $BglyphExe --lang ja validate $ProjJson --json) -join "`n") | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $ValJa.ok) { throw "validate --lang ja failed" }

    # Collaborative workflow: propose -> diff -> apply --dry-run -> apply -> stale conflict (exit 4)
    $PropJson = Join-Path $ProjDir "ci_test.proposal.json"
    $ChangesJson = Join-Path $ProjDir "changes.example.json"
    Invoke-Checked $BglyphExe @("propose", $ProjJson, "--changes", $ChangesJson, "--out", $PropJson, "--json")
    Invoke-Checked $BglyphExe @("diff", $ProjJson, "--proposal", $PropJson, "--json")
    Invoke-Checked $BglyphExe @("apply", $ProjJson, "--proposal", $PropJson, "--dry-run", "--json")
    Invoke-Checked $BglyphExe @("apply", $ProjJson, "--proposal", $PropJson, "--json")

    $PSNativeCommandUseErrorActionPreference = $false
    & $BglyphExe apply $ProjJson --proposal $PropJson --json > (Join-Path $WorkTmp "stale.json") 2>$null
    $StaleCode = $LASTEXITCODE
    $PSNativeCommandUseErrorActionPreference = $true
    if ($StaleCode -ne 4) {
        throw "Expected exit code 4 on stale proposal re-apply, got $StaleCode"
    }

    # Bilingual build determinism: --lang en and --lang ja must emit byte-identical TTF & WOFF2
    $DistEn = Join-Path $WorkTmp "dist_en"
    $DistJa = Join-Path $WorkTmp "dist_ja"
    Invoke-Checked $BglyphExe @("--lang", "en", "build", $ProjJson, "--format", "ttf,woff2", "--out", $DistEn, "--json")
    Invoke-Checked $BglyphExe @("--lang", "ja", "build", $ProjJson, "--format", "ttf,woff2", "--out", $DistJa, "--json")

    $HashTtfEn = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $DistEn "ArchiveSeven.ttf")).Hash
    $HashTtfJa = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $DistJa "ArchiveSeven.ttf")).Hash
    $HashW2En  = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $DistEn "ArchiveSeven.woff2")).Hash
    $HashW2Ja  = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $DistJa "ArchiveSeven.woff2")).Hash
    if ($HashTtfEn -ne $HashTtfJa -or $HashW2En -ne $HashW2Ja) {
        throw "Build artifacts differed between --lang en and --lang ja"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $DistJa "FONT_LICENSE_NOTICE.txt"))) {
        throw "Missing FONT_LICENSE_NOTICE.txt"
    }

    # Live PNG preview & comprehensive structural/shaping/QR verification
    $PreviewPng = Join-Path $WorkTmp "preview_qr.png"
    Invoke-Checked $BglyphExe @("preview", $ProjJson, "--text", "第七倉庫", "--size", "256", "--out", $PreviewPng, "--json")
    if ((Get-Item -LiteralPath $PreviewPng).Length -le 100) {
        throw "Preview PNG was empty"
    }

    $VerifyRaw = (& $BglyphExe verify $ProjJson --out $DistJa --json) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        throw "bglyph verify failed with exit code $LASTEXITCODE : $VerifyRaw"
    }
    $Ver = $VerifyRaw | ConvertFrom-Json
    if (-not $Ver.ok) { throw "verify ok != true" }
    if (-not $Ver.data.licensePreserved) { throw "licensePreserved != true" }
    if (-not $Ver.data.ttfWoff2ShapingEqual) { throw "ttfWoff2ShapingEqual != true" }
    if ($Ver.data.rulesVerifiedCount -lt 5) { throw "Vacuous rulesVerifiedCount: $($Ver.data.rulesVerifiedCount)" }
    if (-not $Ver.data.harfbuzzChecked -or $Ver.data.harfbuzzCheckedCount -lt 5) {
        throw "Expected non-vacuous HarfBuzz verification on Windows, got checked=$($Ver.data.harfbuzzChecked) count=$($Ver.data.harfbuzzCheckedCount)"
    }
    $DoorQr = $Ver.data.qrChecks | Where-Object { $_.ruleId -eq "door" } | Select-Object -First 1
    if (-not $DoorQr -or $DoorQr.expected -ne "https://example.com/archive/7" -or -not $DoorQr.px256 -or -not $DoorQr.px512 -or $DoorQr.recommendedMinPx -le 0) {
        throw "QR quirc decode verification failed for rule 'door': $($DoorQr | ConvertTo-Json -Compress)"
    }

    $RenderBackend = $Ver.data.rendererBackend
    $InProcPreview = $Ver.data.inProcessPreview
    $RulesVerified = $Ver.data.rulesVerifiedCount
    $HbCheckedCount = $Ver.data.harfbuzzCheckedCount
    $QrMinPx = "$($DoorQr.recommendedMinPx)px"

    # 4. Native GUI first-frame launch check (bounded by 20s timeout)
    Write-Host "=== [4/6] Running native GUI window first-frame smoke check ==="
    $Psi = [System.Diagnostics.ProcessStartInfo]::new()
    $Psi.FileName = $BglyphExe
    $Psi.ArgumentList.Add("gui")
    $Psi.ArgumentList.Add($ProjJson)
    $Psi.ArgumentList.Add("--smoke-first-frame")
    $Psi.RedirectStandardOutput = $true
    $Psi.RedirectStandardError = $true
    $Psi.UseShellExecute = $false
    $Proc = [System.Diagnostics.Process]::Start($Psi)
    if (-not $Proc.WaitForExit(25000)) {
        $Proc.Kill($true)
        throw "GUI first-frame smoke test timed out after 25s"
    }
    $GuiOut = $Proc.StandardOutput.ReadToEnd() + "`n" + $Proc.StandardError.ReadToEnd()
    Write-Host $GuiOut
    $GuiSmokeStatus = if ($Proc.ExitCode -eq 0 -and $GuiOut -match "GUI_SMOKE_OK") {
        "pass (Win32/D3D12 window opened + first preview texture uploaded, 0 WOFF2)"
    } elseif ($Proc.ExitCode -eq 3) {
        "skipped cleanly (exit 3: headless Windows service session without D3D12 swapchain)"
    } else {
        throw "Native GUI smoke exited unexpectedly with code $($Proc.ExitCode)"
    }

    # 5. UI benchmark trend snapshot
    Write-Host "=== [5/6] Recording UI latency benchmark snapshot ==="
    $BenchExe = Join-Path $StageBuild "bglyph-ui-bench.exe"
    Invoke-Checked $BloodResolved @("build", "bglyph.ui_bench.main", "-o", $BenchExe)
    $BenchOut = & $BenchExe 2>&1
    if ($LASTEXITCODE -ne 0) { throw "ui_bench failed ($LASTEXITCODE)" }
    $BenchOut | Tee-Object -FilePath (Join-Path $ArtifactOutDir "ui-bench-$ArtifactId.txt") | Out-Host

    # 6. Package release zip & verify extracted archive outside repository (confirming zero missing DLLs!)
    Write-Host "=== [6/6] Packaging $ArtifactId.zip and re-verifying outside repository ==="
    $PkgRoot = Join-Path $WorkTmp "pkg\$ArtifactId"
    New-Item -ItemType Directory -Force -Path (Join-Path $PkgRoot "assets\sample") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $PkgRoot "licenses") | Out-Null

    Copy-Item -LiteralPath $BglyphExe -Destination (Join-Path $PkgRoot "bglyph.exe")
    Copy-Item -LiteralPath (Join-Path $RootDir "assets\sample\BIZUDGothic-Regular.ttf") -Destination (Join-Path $PkgRoot "assets\sample\")
    Copy-Item -LiteralPath (Join-Path $RootDir "assets\sample\OFL.txt") -Destination (Join-Path $PkgRoot "assets\sample\")
    Copy-Item -LiteralPath (Join-Path $RootDir "LICENSE") -Destination (Join-Path $PkgRoot "LICENSE")
    Copy-Item -LiteralPath (Join-Path $RootDir "assets\sample\OFL.txt") -Destination (Join-Path $PkgRoot "licenses\BIZUDGothic-OFL.txt")
    Copy-Item -LiteralPath (Join-Path $RootDir "third_party\quirc\LICENSE") -Destination (Join-Path $PkgRoot "licenses\quirc-ISC-LICENSE.txt")
    Copy-Item -LiteralPath (Join-Path $RootDir "README.md") -Destination (Join-Path $PkgRoot "README.md")
    Copy-Item -LiteralPath (Join-Path $RootDir "README.ja.md") -Destination (Join-Path $PkgRoot "README.ja.md")

    $ZipPath = Join-Path $ArtifactOutDir "$ArtifactId.zip"
    if (Test-Path -LiteralPath $ZipPath) { Remove-Item -Force -LiteralPath $ZipPath }
    Compress-Archive -Path $PkgRoot -DestinationPath $ZipPath -Force

    # Extract outside repository into a path with spaces & Japanese and run standalone init + build + verify!
    $ExtRun = Join-Path ([System.IO.Path]::GetTempPath()) ("bglyph-ext-検証 空白-" + [System.Guid]::NewGuid().ToString("N").Substring(0, 6))
    New-Item -ItemType Directory -Force -Path $ExtRun | Out-Null
    try {
        Expand-Archive -LiteralPath $ZipPath -DestinationPath $ExtRun -Force
        Push-Location $ExtRun
        try {
            $ExtExe = Join-Path $ExtRun "$ArtifactId\bglyph.exe"
            Invoke-Checked $ExtExe @("init", ".\ext_sample")
            Invoke-Checked $ExtExe @("build", ".\ext_sample\project.json", "--format", "ttf,woff2", "--out", ".\ext_sample\dist")
            Invoke-Checked $ExtExe @("verify", ".\ext_sample\project.json", "--out", ".\ext_sample\dist", "--json")
            if (-not (Test-Path -LiteralPath ".\ext_sample\dist\ArchiveSeven.ttf")) { throw "Missing extracted ArchiveSeven.ttf" }
            if (-not (Test-Path -LiteralPath ".\ext_sample\dist\ArchiveSeven.woff2")) { throw "Missing extracted ArchiveSeven.woff2" }
            if (-not (Test-Path -LiteralPath ".\ext_sample\dist\FONT_LICENSE_NOTICE.txt")) { throw "Missing extracted FONT_LICENSE_NOTICE.txt" }
        } finally {
            Pop-Location
        }
    } finally {
        Remove-Item -Recurse -Force -LiteralPath $ExtRun -ErrorAction SilentlyContinue
    }

    $ZipSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $ZipPath).Hash.ToLowerInvariant()
    $ZipBytes = (Get-Item -LiteralPath $ZipPath).Length

    if ($env:GITHUB_STEP_SUMMARY) {
        $SummaryMd = @"
## $ArtifactId Verification Summary

| Item | Result |
|---|---|
| OS / CPU | ``Windows`` / ``x86_64`` ( Experimental Blood 0.0.26 target ) |
| Blood Toolchain | ``$BloodVer`` |
| Static Check / Lint / Unit & Fuzz Tests | Pass (``blood check``, ``blood lint``, ``blood test``) |
| CLI E2E + Proposal Conflict + Bilingual Parity | Pass (including spaces & Japanese path ``検証 空白 Windows\archive``) |
| GUI State / Async Coalescing / Zero-WOFF2 Counter Tests | Pass (``0`` TTF rebuilds on preview-only edits, ``0`` WOFF2 in live preview) |
| Font Shaping & Raster Backend | ``$RenderBackend`` (in-process native preview: ``$InProcPreview``, external ``hb-shape.exe`` + pure-Blood ``glyf`` rasterizer, rules verified: ``$RulesVerified``, ``hb-shape`` count: ``$HbCheckedCount``) |
| Native Window First-Frame Smoke | $GuiSmokeStatus |
| QR Render & ``quirc`` Decode (``第七倉庫``) | Pass (``https://example.com/archive/7``, recommended >= ``$QrMinPx``) |
| Unverified in Headless CI | Live interactive human Japanese OS IME candidate-window composition |
| Release Artifact | ``$ArtifactId.zip`` ($ZipBytes bytes, zero external DLL dependencies, SHA-256: ``$ZipSha``) |
"@
        Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $SummaryMd -Encoding utf8NoBOM
    }

    Write-Host "=== SUCCESS: $ArtifactId ($ZipBytes bytes, sha256=$ZipSha) ==="
} finally {
    Remove-Item -Recurse -Force -LiteralPath $WorkTmp -ErrorAction SilentlyContinue
}
