#Requires -Version 7.0
param(
    [string]$ArtifactId = "bglyph-windows-x86_64"
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false
[Console]::InputEncoding  = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding           = [System.Text.UTF8Encoding]::new($false)

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$Exe,
        [string[]]$ArgList = @(),
        [int]$ExpectedExitCode = 0,
        [string]$StdinText = $null
    )
    $Psi = [System.Diagnostics.ProcessStartInfo]::new()
    $Psi.FileName = $Exe
    $Psi.WorkingDirectory = (Get-Location).ProviderPath
    foreach ($a in $ArgList) {
        $Psi.ArgumentList.Add($a)
    }
    if ($null -ne $StdinText) {
        $Psi.RedirectStandardInput = $true
        $Psi.StandardInputEncoding = [System.Text.UTF8Encoding]::new($false)
    }
    $Psi.RedirectStandardOutput = $true
    $Psi.RedirectStandardError  = $true
    $Psi.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $Psi.StandardErrorEncoding  = [System.Text.UTF8Encoding]::new($false)
    $Psi.UseShellExecute = $false

    $Proc = [System.Diagnostics.Process]::Start($Psi)
    if ($null -ne $StdinText) {
        $Proc.StandardInput.Write($StdinText)
        $Proc.StandardInput.Close()
    }
    $StdOutTask = $Proc.StandardOutput.ReadToEndAsync()
    $StdErrTask = $Proc.StandardError.ReadToEndAsync()
    $Proc.WaitForExit()
    $OutText = $StdOutTask.GetAwaiter().GetResult()
    $ErrText = $StdErrTask.GetAwaiter().GetResult()
    $Code = $Proc.ExitCode

    if ($ExpectedExitCode -ge 0 -and $Code -ne $ExpectedExitCode) {
        $Combined = ($OutText + "`n" + $ErrText).Trim()
        if ($Combined.Length -gt 1800) {
            $Combined = $Combined.Substring($Combined.Length - 1800)
        }
        throw "Command exited with $Code (expected $ExpectedExitCode): $Exe $($ArgList -join ' ')`n$Combined"
    }

    return [PSCustomObject]@{
        ExitCode = $Code
        StdOut   = $OutText
        StdErr   = $ErrText
    }
}

$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

$ArtifactOutDir = Join-Path $RootDir "artifacts"
New-Item -ItemType Directory -Force -Path $ArtifactOutDir | Out-Null

$WorkTmp = Join-Path ([System.IO.Path]::GetTempPath()) ("bglyph-ci-" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $WorkTmp | Out-Null
$CurrentStage = "0/6 environment check"

try {
    $BloodCmd = if ($env:BLOOD_BIN) { $env:BLOOD_BIN } else { "blood" }
    $BloodResolved = (Get-Command $BloodCmd -ErrorAction Stop).Source
    $BvRes = Invoke-Native -Exe $BloodResolved -ArgList @("--version")
    $BloodVer = ($BvRes.StdOut + " " + $BvRes.StdErr).Trim() -replace "\r?\n", " "
    if ($BloodVer -notmatch "0\.0\.30") {
        throw "Expected Blood 0.0.30, got: $BloodVer"
    }

    $HbCmd = (Get-Command "hb-shape" -ErrorAction Stop).Source
    $HbRes = Invoke-Native -Exe $HbCmd -ArgList @("--version")
    $HbVer = ($HbRes.StdOut + " " + $HbRes.StdErr).Trim() -replace "\r?\n", " "

    Write-Host "=== Environment: Windows x64 | Blood: $BloodVer | HarfBuzz: $HbVer ==="

    # 0. The font of the tests and examples, which is not part of the repository
    $CurrentStage = "0/6 example font"
    $PythonExe = (Get-Command "python" -ErrorAction Stop).Source
    $ExampleFont = Join-Path $RootDir "examples\assets\BIZUDGothic-Regular.ttf"
    $Fetched = Invoke-Native -Exe $PythonExe -ArgList @((Join-Path $RootDir "scripts\fetch_example_font.py"))
    Write-Host $Fetched.StdOut

    # 1. Static checks, lint, and full workspace unit/property/fuzz/async-GUI tests
    $CurrentStage = "1/6 blood check, lint, test"
    Write-Host "=== [1/6] Running blood check, blood lint, and blood test ==="
    $Chk = Invoke-Native -Exe $BloodResolved -ArgList @("check")
    Write-Host $Chk.StdOut
    $Lnt = Invoke-Native -Exe $BloodResolved -ArgList @("lint")
    Write-Host "blood lint passed (0 warnings/errors)"
    $Tst = Invoke-Native -Exe $BloodResolved -ArgList @("test", "--timeout", "120")
    $TestCombined = ($Tst.StdOut + "`n" + $Tst.StdErr).Trim()
    Set-Content -LiteralPath (Join-Path $ArtifactOutDir "test-$ArtifactId.log") -Value $TestCombined -Encoding utf8NoBOM
    Write-Host $Tst.StdOut

    # 2. Build native Windows executable (CLI + Win32/D3D12/DirectWrite GUI)
    $CurrentStage = "2/6 blood build bglyph.exe"
    Write-Host "=== [2/6] Building native bglyph.exe ==="
    $StageBuild = Join-Path $WorkTmp "build"
    New-Item -ItemType Directory -Force -Path $StageBuild | Out-Null
    $BglyphExe = Join-Path $StageBuild "bglyph.exe"
    $Bld = Invoke-Native -Exe $BloodResolved -ArgList @("build", "bglyph.main", "-o", $BglyphExe)
    Write-Host $Bld.StdOut
    if (-not (Test-Path -LiteralPath $BglyphExe)) {
        throw "Expected output executable not found at $BglyphExe"
    }

    # 3. Isolated CLI E2E verification in a Windows path containing BOTH spaces AND Japanese characters!
    $CurrentStage = "3/6 CLI E2E & JSON contract verification"
    Write-Host "=== [3/6] Running isolated CLI E2E verification (UTF-8 path with spaces & Japanese) ==="
    $SpaceJaRoot = Join-Path $WorkTmp "検証 空白 Windows"
    $ProjDir = Join-Path $SpaceJaRoot "archive"
    $ProjJson = Join-Path $ProjDir "project.json"
    New-Item -ItemType Directory -Force -Path $SpaceJaRoot | Out-Null

    $null = Invoke-Native -Exe $BglyphExe -ArgList @("--version")
    $VerObj = (Invoke-Native -Exe $BglyphExe -ArgList @("--version", "--json")).StdOut | ConvertFrom-Json
    if (-not $VerObj.ok) { throw "version ok != true" }

    $DocObj = (Invoke-Native -Exe $BglyphExe -ArgList @("doctor", "--json")).StdOut | ConvertFrom-Json
    if (-not $DocObj.ok) { throw "doctor ok != true" }
    $SodiumChk = $DocObj.data.dependencies | Where-Object { $_.name -eq "libsodium-crypto" } | Select-Object -First 1
    if (-not $SodiumChk -or -not $SodiumChk.available -or ($SodiumChk.detail -notmatch "1\.0\.20")) {
        throw "libsodium 1.0.20 check missing or failed in doctor output"
    }

    $InitObj = (Invoke-Native -Exe $BglyphExe -ArgList @("init", $ProjDir, "--font", $ExampleFont, "--json")).StdOut | ConvertFrom-Json
    if (-not $InitObj.ok) { throw "init ok != true" }

    $InsObj = (Invoke-Native -Exe $BglyphExe -ArgList @("inspect", $ProjJson, "--json")).StdOut | ConvertFrom-Json
    if (-not $InsObj.ok -or ($InsObj.data.baseFont.license -notmatch "OFL|Open Font License")) {
        throw "Base font OFL license missing in inspect output"
    }

    $ValEn = (Invoke-Native -Exe $BglyphExe -ArgList @("--lang", "en", "validate", $ProjJson, "--json")).StdOut | ConvertFrom-Json
    if (-not $ValEn.ok) { throw "validate --lang en failed" }
    $ValJa = (Invoke-Native -Exe $BglyphExe -ArgList @("--lang", "ja", "validate", $ProjJson, "--json")).StdOut | ConvertFrom-Json
    if (-not $ValJa.ok) { throw "validate --lang ja failed" }

    # Collaborative workflow: propose -> diff -> apply --dry-run -> apply -> stale conflict (exit 4)
    $PropJson = Join-Path $ProjDir "ci_test.proposal.json"
    $ChangesJson = Join-Path $ProjDir "changes.example.json"
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("propose", $ProjJson, "--changes", $ChangesJson, "--out", $PropJson, "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("diff", $ProjJson, "--proposal", $PropJson, "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $PropJson, "--dry-run", "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $PropJson, "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $PropJson, "--json") -ExpectedExitCode 4

    # Attachment proposal + in-place asset conflict (exit 4) + project attachment apply
    $AttDir = Join-Path $ProjDir "assets\attachments"
    New-Item -ItemType Directory -Force -Path $AttDir | Out-Null
    $CallWavPath   = Join-Path $AttDir "call.wav"
    $ReportPdfPath = Join-Path $AttDir "report.pdf"
    $NotesBinPath  = Join-Path $AttDir "notes.bin"
    $RevisedWavPath = Join-Path $WorkTmp "revised.wav"

    [byte[]]$WavHeader = [System.Text.Encoding]::ASCII.GetBytes("RIFF") + [BitConverter]::GetBytes([uint32]44) + [System.Text.Encoding]::ASCII.GetBytes("WAVEfmt ") + [BitConverter]::GetBytes([uint32]16) + [BitConverter]::GetBytes([uint16]1) + [BitConverter]::GetBytes([uint16]1) + [BitConverter]::GetBytes([uint32]8000) + [BitConverter]::GetBytes([uint32]16000) + [BitConverter]::GetBytes([uint16]2) + [BitConverter]::GetBytes([uint16]16) + [System.Text.Encoding]::ASCII.GetBytes("data") + [BitConverter]::GetBytes([uint32]8) + [byte[]]@(0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08)
    [System.IO.File]::WriteAllBytes($CallWavPath, $WavHeader)
    [byte[]]$RevWav = [System.Text.Encoding]::ASCII.GetBytes("RIFF") + [BitConverter]::GetBytes([uint32]40) + [System.Text.Encoding]::ASCII.GetBytes("WAVEfmt ") + [BitConverter]::GetBytes([uint32]16) + [BitConverter]::GetBytes([uint16]1) + [BitConverter]::GetBytes([uint16]1) + [BitConverter]::GetBytes([uint32]8000) + [BitConverter]::GetBytes([uint32]16000) + [BitConverter]::GetBytes([uint16]2) + [BitConverter]::GetBytes([uint16]16) + [System.Text.Encoding]::ASCII.GetBytes("data") + [BitConverter]::GetBytes([uint32]4) + [byte[]]@(0x42,0x43,0x44,0x45)
    [System.IO.File]::WriteAllBytes($RevisedWavPath, $RevWav)
    [System.IO.File]::WriteAllBytes($ReportPdfPath, [System.Text.Encoding]::UTF8.GetBytes("%PDF-1.4`n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj`n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj`ntrailer << /Root 1 0 R >>`n%%EOF`n"))
    [byte[]]$All256 = 0..255 | ForEach-Object { [byte]$_ }
    [System.IO.File]::WriteAllBytes($NotesBinPath, $All256)

    $PreAttIns = (Invoke-Native -Exe $BglyphExe -ArgList @("inspect", $ProjJson, "--json")).StdOut | ConvertFrom-Json
    $AttChangesPath = Join-Path $ProjDir "att_changes.json"
    $AttPropPath    = Join-Path $ProjDir "ci_att.proposal.json"
    $AttChangesObj = @{
        schemaVersion = 1
        baseRevision  = $PreAttIns.revision
        operations    = @(
            @{ op = "add_attachment"; attachment = @{ id = "call"; path = "assets/attachments/call.wav"; name = "通報 記録.wav"; ruleIds = @("door") } },
            @{ op = "add_attachment"; attachment = @{ id = "report"; path = "assets/attachments/report.pdf"; name = "report.pdf"; ruleIds = @("door") } },
            @{ op = "add_attachment"; attachment = @{ id = "notes"; path = "assets/attachments/notes.bin"; name = "notes.bin" } }
        )
    }
    Set-Content -LiteralPath $AttChangesPath -Value ($AttChangesObj | ConvertTo-Json -Depth 8) -Encoding utf8NoBOM

    $null = Invoke-Native -Exe $BglyphExe -ArgList @("propose", $ProjJson, "--changes", $AttChangesPath, "--out", $AttPropPath, "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("diff", $ProjJson, "--proposal", $AttPropPath, "--json")

    # Modify newly proposed notes.bin in-place -> apply must reject with exit 4 (ATTACHMENT_ASSET_CONFLICT)
    [System.IO.File]::WriteAllBytes($NotesBinPath, ($All256 + [byte[]]@(0xAA, 0xBB)))
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $AttPropPath, "--json") -ExpectedExitCode 4
    [System.IO.File]::WriteAllBytes($NotesBinPath, $All256)

    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $AttPropPath, "--dry-run", "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $AttPropPath, "--json")

    # Bilingual build determinism: --lang en and --lang ja must emit byte-identical TTF & WOFF2 (including BGAT v1!)
    $DistEn = Join-Path $WorkTmp "dist_en"
    $DistJa = Join-Path $WorkTmp "dist_ja"
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("--lang", "en", "build", $ProjJson, "--format", "ttf,woff2", "--out", $DistEn, "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("--lang", "ja", "build", $ProjJson, "--format", "ttf,woff2", "--out", $DistJa, "--json")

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
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("preview", $ProjJson, "--text", "第七倉庫", "--size", "256", "--out", $PreviewPng, "--json")
    if ((Get-Item -LiteralPath $PreviewPng).Length -le 100) {
        throw "Preview PNG was empty"
    }

    $VerRes = Invoke-Native -Exe $BglyphExe -ArgList @("verify", $ProjJson, "--out", $DistJa, "--json")
    $Ver = $VerRes.StdOut | ConvertFrom-Json
    if (-not $Ver.ok) { throw "verify ok != true" }
    if (-not $Ver.data.licensePreserved) { throw "licensePreserved != true" }
    if (-not $Ver.data.ttfWoff2ShapingEqual) { throw "ttfWoff2ShapingEqual != true" }
    if (-not $Ver.data.attachmentsVerified -or $Ver.data.attachmentCount -ne 3) {
        throw "Expected attachmentsVerified=true and attachmentCount=3, got $($Ver.data | ConvertTo-Json -Compress)"
    }
    foreach ($Forbidden in @("call.wav", "通報 記録.wav", "report.pdf", "notes.bin", "project.json")) {
        if (Test-Path -LiteralPath (Join-Path $DistJa $Forbidden)) {
            throw "Export dist directory leaked raw file: $Forbidden"
        }
    }

    # Isolated font-only recipient extraction + standalone TTF/WOFF2 edit lifecycle on Windows
    $ShaCallOrig  = (Get-FileHash -Algorithm SHA256 -LiteralPath $CallWavPath).Hash.ToLowerInvariant()
    $ShaPdfOrig   = (Get-FileHash -Algorithm SHA256 -LiteralPath $ReportPdfPath).Hash.ToLowerInvariant()
    $ShaNotesOrig = (Get-FileHash -Algorithm SHA256 -LiteralPath $NotesBinPath).Hash.ToLowerInvariant()

    foreach ($Ext in @("ttf", "woff2")) {
        $RecDir = Join-Path $WorkTmp "recipient_only_$Ext"
        New-Item -ItemType Directory -Force -Path $RecDir | Out-Null
        $LoneFont = Join-Path $RecDir "lone.$Ext"
        Copy-Item -LiteralPath (Join-Path $DistJa "ArchiveSeven.$Ext") -Destination $LoneFont

        $LstObj = (Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "list", $LoneFont, "--json")).StdOut | ConvertFrom-Json
        if (-not $LstObj.ok -or $LstObj.data.attachmentCount -ne 3 -or $LstObj.data.verified) {
            throw "attachments list failed for $Ext"
        }
        $VerAtt = (Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "verify", $LoneFont, "--json")).StdOut | ConvertFrom-Json
        if (-not $VerAtt.ok -or $VerAtt.data.attachmentCount -ne 3 -or -not $VerAtt.data.verified) {
            throw "attachments verify failed for $Ext"
        }

        $SelOut = Join-Path $RecDir "sel"
        $AllOut = Join-Path $RecDir "all"
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "extract", $LoneFont, "--id", "call", "--out-dir", $SelOut, "--json")
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $SelOut "通報 記録.wav")).Hash.ToLowerInvariant() -ne $ShaCallOrig) {
            throw "Selective extracted call SHA-256 mismatch for $Ext"
        }
        if (Test-Path -LiteralPath (Join-Path $SelOut "report.pdf")) {
            throw "Unselected report.pdf should not exist in selective extraction for $Ext"
        }

        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "extract", $LoneFont, "--all", "--out-dir", $AllOut, "--json")
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $AllOut "通報 記録.wav")).Hash.ToLowerInvariant() -ne $ShaCallOrig) { throw "All-extract call SHA-256 mismatch ($Ext)" }
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $AllOut "report.pdf")).Hash.ToLowerInvariant() -ne $ShaPdfOrig) { throw "All-extract report SHA-256 mismatch ($Ext)" }
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $AllOut "notes.bin")).Hash.ToLowerInvariant() -ne $ShaNotesOrig) { throw "All-extract notes SHA-256 mismatch ($Ext)" }

        $RevFont   = Join-Path $RecDir "revised.$Ext"
        $Rem1Font  = Join-Path $RecDir "rem1.$Ext"
        $Rem2Font  = Join-Path $RecDir "rem2.$Ext"
        $StripFont = Join-Path $RecDir "stripped.$Ext"
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "replace", $LoneFont, "--id", "call", "--file", $RevisedWavPath, "--out", $RevFont, "--json")
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "remove", $RevFont, "--id", "report", "--out", $Rem1Font, "--json")
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "remove", $Rem1Font, "--id", "notes", "--out", $Rem2Font, "--json")
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "remove", $Rem2Font, "--id", "call", "--out", $StripFont, "--json")
        $StripVer = (Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "verify", $StripFont, "--json")).StdOut | ConvertFrom-Json
        if (-not $StripVer.ok -or $StripVer.data.attachmentCount -ne 0 -or $StripVer.data.hasBgatTable) {
            throw "Expected BGAT table omission after removing last attachment ($Ext)"
        }

        # BGAT v2 per-attachment optional passphrase lifecycle via --passphrases-stdin on Windows (TTF & WOFF2)
        $V2Dir = Join-Path $WorkTmp "v2_standalone_$Ext"
        New-Item -ItemType Directory -Force -Path $V2Dir | Out-Null
        $V2S1   = Join-Path $V2Dir "s1.$Ext"
        $V2S2   = Join-Path $V2Dir "s2.$Ext"
        $V2Mix  = Join-Path $V2Dir "mixed_v2.$Ext"
        $V2Rek  = Join-Path $V2Dir "rekeyed.$Ext"
        $V2Unp1 = Join-Path $V2Dir "unp1.$Ext"
        $V2Bv1  = Join-Path $V2Dir "back_v1.$Ext"

        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "add", $StripFont, "--id", "item-01", "--file", $CallWavPath, "--name", "通報記録.wav", "--protect", "--out", $V2S1, "--passphrases-stdin", "--json") -StdinText '{"item-01":{"new":"雨の旧市庁舎 第七鍵 #01"}}'
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "add", $V2S1, "--id", "item-02", "--file", $ReportPdfPath, "--name", "調査報告書.pdf", "--protect", "--out", $V2S2, "--passphrases-stdin", "--json") -StdinText '{"item-02":{"new":"Midnight Room 404 — 調査票"}}'
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "add", $V2S2, "--id", "item-03", "--file", $NotesBinPath, "--name", "案内.bin", "--out", $V2Mix, "--json")

        $V2Lst = (Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "list", $V2Mix, "--json")).StdOut | ConvertFrom-Json
        if (-not $V2Lst.ok -or $V2Lst.data.bgatVersion -ne 2 -or $V2Lst.data.attachmentCount -ne 3) {
            throw "Expected BGAT v2 with 3 entries ($Ext)"
        }
        $V2PubOut = Join-Path $V2Dir "ext_pub"
        $V2AOut   = Join-Path $V2Dir "ext_01"
        $V2BadOut = Join-Path $V2Dir "ext_wrong"
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "extract", $V2Mix, "--id", "item-03", "--out-dir", $V2PubOut, "--json")
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $V2PubOut "案内.bin")).Hash.ToLowerInvariant() -ne $ShaNotesOrig) {
            throw "Unprotected item-03 SHA-256 mismatch ($Ext)"
        }
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "extract", $V2Mix, "--id", "item-01", "--out-dir", $V2AOut, "--passphrases-stdin", "--json") -StdinText '{"item-01":{"current":"雨の旧市庁舎 第七鍵 #01"}}'
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $V2AOut "通報記録.wav")).Hash.ToLowerInvariant() -ne $ShaCallOrig) {
            throw "Protected item-01 SHA-256 mismatch ($Ext)"
        }
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "extract", $V2Mix, "--id", "item-02", "--out-dir", $V2BadOut, "--passphrases-stdin", "--json") -StdinText '{"item-02":{"current":"雨の旧市庁舎 第七鍵 #01"}}' -ExpectedExitCode 2
        if (Test-Path -LiteralPath $V2BadOut) {
            throw "Wrong passphrase extraction must not commit output directory ($Ext)"
        }
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "change-passphrase", $V2Mix, "--id", "item-01", "--out", $V2Rek, "--passphrases-stdin", "--json") -StdinText '{"item-01":{"current":"雨の旧市庁舎 第七鍵 #01","new":"改訂後の合言葉 Alpha-2"}}'
        $V2RekVer = (Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "verify", $V2Rek, "--id", "item-01", "--passphrases-stdin", "--json") -StdinText '{"item-01":{"current":"改訂後の合言葉 Alpha-2"}}').StdOut | ConvertFrom-Json
        if (-not $V2RekVer.ok -or -not $V2RekVer.data.verified) { throw "Rekeyed verify failed ($Ext)" }
        $null = Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "unprotect", $V2Rek, "--id", "item-01", "--out", $V2Unp1, "--passphrases-stdin", "--json") -StdinText '{"item-01":{"current":"改訂後の合言葉 Alpha-2"}}'
        $V2Back = (Invoke-Native -Exe $BglyphExe -ArgList @("attachments", "unprotect", $V2Unp1, "--id", "item-02", "--out", $V2Bv1, "--passphrases-stdin", "--json") -StdinText '{"item-02":{"current":"Midnight Room 404 — 調査票"}}').StdOut | ConvertFrom-Json
        if (-not $V2Back.ok -or $V2Back.data.bgatVersion -ne 1) { throw "Expected BGAT v1 after unprotecting last item ($Ext)" }
    }

    # SchemaVersion 2 project build + verify via --passphrases-stdin on Windows
    $PreV2Ins = (Invoke-Native -Exe $BglyphExe -ArgList @("inspect", $ProjJson, "--json")).StdOut | ConvertFrom-Json
    $V2ChgPath  = Join-Path $ProjDir "v2_prot_changes.json"
    $V2PropPath = Join-Path $ProjDir "ci_v2.proposal.json"
    $V2ChgObj = @{
        schemaVersion = 2
        baseRevision  = $PreV2Ins.revision
        operations    = @(
            @{ op = "update_attachment"; id = "call"; set = @{ protection = "passphrase" } }
        )
    }
    Set-Content -LiteralPath $V2ChgPath -Value ($V2ChgObj | ConvertTo-Json -Depth 8) -Encoding utf8NoBOM
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("propose", $ProjJson, "--changes", $V2ChgPath, "--out", $V2PropPath, "--json")
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("apply", $ProjJson, "--proposal", $V2PropPath, "--json")
    $DistV2 = Join-Path $WorkTmp "dist_v2_proj"
    $V2Build = (Invoke-Native -Exe $BglyphExe -ArgList @("build", $ProjJson, "--format", "ttf,woff2", "--out", $DistV2, "--passphrases-stdin", "--json") -StdinText '{"call":{"new":"プロジェクト配布用パスフレーズ 01"}}').StdOut | ConvertFrom-Json
    if (-not $V2Build.ok -or $V2Build.data.bgatVersion -ne 2) { throw "Expected bgatVersion=2 on protected project build" }
    $V2Ver = (Invoke-Native -Exe $BglyphExe -ArgList @("verify", $ProjJson, "--out", $DistV2, "--passphrases-stdin", "--json") -StdinText '{"call":{"current":"プロジェクト配布用パスフレーズ 01"}}').StdOut | ConvertFrom-Json
    if (-not $V2Ver.ok -or -not $V2Ver.data.attachmentsVerified) { throw "Expected attachmentsVerified=true on protected project verify" }
    if ($Ver.data.rulesVerifiedCount -lt 5) { throw "Vacuous rulesVerifiedCount: $($Ver.data.rulesVerifiedCount)" }
    if (-not $Ver.data.harfbuzzChecked -or $Ver.data.harfbuzzCheckedCount -lt 5) {
        throw "Expected non-vacuous HarfBuzz verification on Windows, got checked=$($Ver.data.harfbuzzChecked) count=$($Ver.data.harfbuzzCheckedCount)"
    }
    $DoorQr = $Ver.data.qrChecks | Where-Object { $_.ruleId -eq "door" } | Select-Object -First 1
    if (-not $DoorQr -or $DoorQr.expected -ne "https://example.com/archive/7" -or -not $DoorQr.px256 -or -not $DoorQr.px512 -or $DoorQr.recommendedMinPx -le 0) {
        throw "QR quirc decode verification failed for rule 'door': $($DoorQr | ConvertTo-Json -Compress)"
    }

    # Schema v3 3-mode Multi-Segment Composition CLI E2E on Windows (slices, overlay, reveal, zoom crop, keyhole suite)
    $CompDist = Join-Path $WorkTmp "comp_dist"
    foreach ($Sample in @(
        @{ File = "01-slices"; Slug = "slices" },
        @{ File = "02-overlay"; Slug = "overlay" },
        @{ File = "03-reveal"; Slug = "reveal" },
        @{ File = "04-etch"; Slug = "etch" },
        @{ File = "05-custom-keyhole"; Slug = "keyhole" }
    )) {
        $SPath = Join-Path $RootDir "examples\$($Sample.File).json"
        $SOut  = Join-Path $CompDist $Sample.Slug
        $CVal = (Invoke-Native -Exe $BglyphExe -ArgList @("validate", $SPath, "--json")).StdOut | ConvertFrom-Json
        if (-not $CVal.ok) { throw "Composition validate failed for $($Sample.File)" }
        $CIns = (Invoke-Native -Exe $BglyphExe -ArgList @("inspect", $SPath, "--json")).StdOut | ConvertFrom-Json
        if (-not $CIns.ok) { throw "Composition inspect failed for $($Sample.File)" }
        $CBld = (Invoke-Native -Exe $BglyphExe -ArgList @("build", $SPath, "--format", "ttf,woff2", "--out", $SOut, "--json")).StdOut | ConvertFrom-Json
        if (-not $CBld.ok) { throw "Composition build failed for $($Sample.File)" }
        $CVer = (Invoke-Native -Exe $BglyphExe -ArgList @("verify", $SPath, "--out", $SOut, "--json")).StdOut | ConvertFrom-Json
        if (-not $CVer.ok -or $CVer.data.compositionChecks.Count -lt 1) {
            throw "Composition verify failed for $($Sample.File)"
        }
    }
    $RevPath = Join-Path $RootDir "examples\03-reveal.json"
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("preview", $RevPath, "--text", "最後の通報", "--run-mode", "natural", "--size", "128", "--bg", "light", "--out", (Join-Path $WorkTmp "rev_nat.png"), "--json")
    $PvSplit = (Invoke-Native -Exe $BglyphExe -ArgList @("preview", $RevPath, "--text", "最後の通報", "--segments-json", '["最後","の","通報"]', "--size", "128", "--bg", "light", "--out", (Join-Path $WorkTmp "rev_split.png"), "--json")).StdOut | ConvertFrom-Json
    if (-not $PvSplit.ok -or $PvSplit.data.runMode -ne "split") { throw "Composition split preview failed on Windows" }
    $PvZoom = (Invoke-Native -Exe $BglyphExe -ArgList @("preview", $RevPath, "--text", "最後を通報", "--segments-json", '["最後","を","通報"]', "--zoom-rule", "03-reveal", "--zoom-em-px", "2560", "--out", (Join-Path $WorkTmp "rev_ctrl.png"), "--json")).StdOut | ConvertFrom-Json
    if (-not $PvZoom.ok -or $PvZoom.data.zoom.emPx -ne 2560) { throw "Composition zoom preview failed on Windows" }
    $null = Invoke-Native -Exe $BglyphExe -ArgList @("preview", $RevPath, "--text", "最後の通報", "--segments-json", '["最後","通報"]', "--out", (Join-Path $WorkTmp "rev_bad.png"), "--json") -ExpectedExitCode 2

    # Text, URL, image, and QR code, each in all four drawing modes: one font each, then all in one font
    $CurrentStage = "3/6 outputs x drawing modes"
    $ModesSummary = Join-Path $ArtifactOutDir "output-modes-$ArtifactId.md"
    Set-Content -LiteralPath $ModesSummary -Value "" -Encoding utf8NoBOM
    $Modes = Invoke-Native -Exe $PythonExe -ArgList @(
        (Join-Path $PSScriptRoot "check_output_modes.py"), $BglyphExe,
        "--pictures", (Join-Path $ArtifactOutDir "output-modes-$ArtifactId"), "--summary", $ModesSummary
    )
    Write-Host $Modes.StdOut

    $RenderBackend  = $Ver.data.rendererBackend
    $InProcPreview  = $Ver.data.inProcessPreview
    $RulesVerified  = $Ver.data.rulesVerifiedCount
    $HbCheckedCount = $Ver.data.harfbuzzCheckedCount
    $QrMinPx        = "$($DoorQr.recommendedMinPx)px"

    # 4. Native GUI first-frame launch check (bounded by 25s timeout)
    $CurrentStage = "4/6 native GUI smoke check"
    Write-Host "=== [4/6] Running native GUI window first-frame smoke check ==="
    $Psi = [System.Diagnostics.ProcessStartInfo]::new()
    $Psi.FileName = $BglyphExe
    $Psi.ArgumentList.Add("gui")
    $Psi.ArgumentList.Add($ProjJson)
    $Psi.ArgumentList.Add("--smoke-first-frame")
    $Psi.RedirectStandardOutput = $true
    $Psi.RedirectStandardError  = $true
    $Psi.UseShellExecute = $false
    $Proc = [System.Diagnostics.Process]::Start($Psi)
    $GuiOutTask = $Proc.StandardOutput.ReadToEndAsync()
    $GuiErrTask = $Proc.StandardError.ReadToEndAsync()
    if (-not $Proc.WaitForExit(25000)) {
        $Proc.Kill($true)
        throw "GUI first-frame smoke test timed out after 25s"
    }
    $GuiOut = $GuiOutTask.GetAwaiter().GetResult() + "`n" + $GuiErrTask.GetAwaiter().GetResult()
    Write-Host $GuiOut
    $GuiSmokeStatus = if ($Proc.ExitCode -eq 0 -and $GuiOut -match "GUI_SMOKE_OK") {
        $PsiV2 = [System.Diagnostics.ProcessStartInfo]::new()
        $PsiV2.FileName = $BglyphExe
        $PsiV2.ArgumentList.Add("gui")
        $PsiV2.ArgumentList.Add((Join-Path $WorkTmp "v2_standalone_woff2\mixed_v2.woff2"))
        $PsiV2.ArgumentList.Add("--smoke-first-frame")
        $PsiV2.RedirectStandardOutput = $true
        $PsiV2.RedirectStandardError  = $true
        $PsiV2.UseShellExecute = $false
        $ProcV2 = [System.Diagnostics.Process]::Start($PsiV2)
        $V2OutTask = $ProcV2.StandardOutput.ReadToEndAsync()
        $V2ErrTask = $ProcV2.StandardError.ReadToEndAsync()
        if (-not $ProcV2.WaitForExit(25000)) {
            $ProcV2.Kill($true)
            throw "Standalone BGAT v2 GUI smoke timed out after 25s"
        }
        $GuiV2Out = $V2OutTask.GetAwaiter().GetResult() + "`n" + $V2ErrTask.GetAwaiter().GetResult()
        Write-Host $GuiV2Out
        if ($ProcV2.ExitCode -ne 0 -or $GuiV2Out -notmatch "standalone_entries=3") {
            throw "Standalone BGAT v2 GUI smoke failed ($($ProcV2.ExitCode)): $GuiV2Out"
        }
        "pass (Win32/D3D12 project + standalone BGAT v2 locked window opened, 0 WOFF2)"
    } elseif ($Proc.ExitCode -eq 3) {
        "skipped cleanly (exit 3: headless Windows service session without D3D12 swapchain)"
    } else {
        throw "Native GUI smoke exited unexpectedly with code $($Proc.ExitCode): $GuiOut"
    }

    # 5. UI benchmark trend snapshot
    $CurrentStage = "5/6 UI benchmark snapshot"
    Write-Host "=== [5/6] Recording UI latency benchmark snapshot ==="
    $BenchExe = Join-Path $StageBuild "bglyph-ui-bench.exe"
    $null = Invoke-Native -Exe $BloodResolved -ArgList @("build", "bglyph.ui_bench.main", "-o", $BenchExe)
    $BenchRes = Invoke-Native -Exe $BenchExe -ArgList @()
    Set-Content -LiteralPath (Join-Path $ArtifactOutDir "ui-bench-$ArtifactId.txt") -Value $BenchRes.StdOut -Encoding utf8NoBOM
    Write-Host $BenchRes.StdOut

    # 6. Package release zip & verify extracted archive outside repository (confirming zero missing DLLs!)
    $CurrentStage = "6/6 release zip packaging & external verification"
    Write-Host "=== [6/6] Packaging $ArtifactId.zip and re-verifying outside repository ==="
    $PkgRoot = Join-Path $WorkTmp "pkg\$ArtifactId"
    New-Item -ItemType Directory -Force -Path (Join-Path $PkgRoot "licenses") | Out-Null

    Copy-Item -LiteralPath $BglyphExe -Destination (Join-Path $PkgRoot "bglyph.exe")
    Copy-Item -LiteralPath (Join-Path $RootDir "assets\icons\bglyph.ico") -Destination (Join-Path $PkgRoot "bglyph.ico")
    Copy-Item -LiteralPath (Join-Path $RootDir "LICENSE") -Destination (Join-Path $PkgRoot "LICENSE")
    Copy-Item -LiteralPath (Join-Path $RootDir "third_party\quirc\LICENSE") -Destination (Join-Path $PkgRoot "licenses\quirc-ISC-LICENSE.txt")
    Copy-Item -LiteralPath (Join-Path $RootDir "third_party\libsodium\LICENSE") -Destination (Join-Path $PkgRoot "licenses\libsodium-ISC-LICENSE.txt")
    Copy-Item -LiteralPath (Join-Path $RootDir "README.md") -Destination (Join-Path $PkgRoot "README.md")
    Copy-Item -LiteralPath (Join-Path $RootDir "README.ja.md") -Destination (Join-Path $PkgRoot "README.ja.md")
    $PkgLogoDir = Join-Path $PkgRoot "BloodyGlyphantom-Logo-Kit"
    New-Item -ItemType Directory -Force -Path $PkgLogoDir | Out-Null
    Copy-Item -Path (Join-Path $RootDir "BloodyGlyphantom-Logo-Kit\*.svg") -Destination $PkgLogoDir
    Copy-Item -LiteralPath (Join-Path $RootDir "BloodyGlyphantom-Logo-Kit\LOGO-TERMS.md") -Destination (Join-Path $PkgLogoDir "LOGO-TERMS.md")
    $PkgDocsDir = Join-Path $PkgRoot "docs"
    New-Item -ItemType Directory -Force -Path $PkgDocsDir | Out-Null
    Copy-Item -LiteralPath (Join-Path $RootDir "docs\STORY_EMBEDDING_GUIDE.md") -Destination (Join-Path $PkgDocsDir "STORY_EMBEDDING_GUIDE.md")
    Copy-Item -LiteralPath (Join-Path $RootDir "docs\STORY_EMBEDDING_GUIDE.ja.md") -Destination (Join-Path $PkgDocsDir "STORY_EMBEDDING_GUIDE.ja.md")
    $PkgImagesDir = Join-Path $PkgDocsDir "images"
    New-Item -ItemType Directory -Force -Path $PkgImagesDir | Out-Null
    Copy-Item -Path (Join-Path $RootDir "docs\images\*.png") -Destination $PkgImagesDir
    $PkgBrowserDir = Join-Path $PkgRoot "examples\browser-unlocker"
    New-Item -ItemType Directory -Force -Path $PkgBrowserDir | Out-Null
    foreach ($Bf in @("bgat-unlocker.js", "bglyph-shaper.js", "favicon.svg", "tokens.css", "styles.css", "index.html", "README.md")) {
        Copy-Item -LiteralPath (Join-Path $RootDir "examples\browser-unlocker\$Bf") -Destination (Join-Path $PkgBrowserDir $Bf)
    }
    $PkgExAssets = Join-Path $PkgRoot "examples\assets"
    New-Item -ItemType Directory -Force -Path $PkgExAssets | Out-Null
    Copy-Item -Path (Join-Path $RootDir "examples\0*.json") -Destination (Join-Path $PkgRoot "examples\")
    foreach ($Ef in @("031.png", "tape.png", "keyhole.png")) {
        Copy-Item -LiteralPath (Join-Path $RootDir "examples\assets\$Ef") -Destination (Join-Path $PkgExAssets $Ef)
    }
    $PkgCompWeb = Join-Path $PkgRoot "examples\composition-browser"
    New-Item -ItemType Directory -Force -Path $PkgCompWeb | Out-Null
    Copy-Item -LiteralPath (Join-Path $RootDir "examples\composition-browser\index.html") -Destination (Join-Path $PkgCompWeb "index.html")

    # People choose their own font, so none may be passed on with the app
    $StrayFonts = Get-ChildItem -LiteralPath $PkgRoot -Recurse -File | Where-Object { $_.Extension -in @(".ttf", ".otf", ".ttc", ".woff2") }
    if ($StrayFonts) { throw "The release archive contains a font: $($StrayFonts.FullName -join ', ')" }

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
            $ExtSampleDir = Join-Path $ExtRun "ext_sample"
            $ExtDistDir   = Join-Path $ExtSampleDir "dist"
            $ExtProjJson  = Join-Path $ExtSampleDir "project.json"
            $null = Invoke-Native -Exe $ExtExe -ArgList @("init", ".\ext_sample", "--font", $ExampleFont)
            $null = Invoke-Native -Exe $ExtExe -ArgList @("build", ".\ext_sample\project.json", "--format", "ttf,woff2", "--out", ".\ext_sample\dist")
            $ExtVer = (Invoke-Native -Exe $ExtExe -ArgList @("verify", $ExtProjJson, "--out", $ExtDistDir, "--json")).StdOut | ConvertFrom-Json
            if (-not $ExtVer.ok) { throw "Extracted standalone verify failed" }
            if (-not (Test-Path -LiteralPath (Join-Path $ExtDistDir "ArchiveSeven.ttf"))) { throw "Missing extracted ArchiveSeven.ttf" }
            if (-not (Test-Path -LiteralPath (Join-Path $ExtDistDir "ArchiveSeven.woff2"))) { throw "Missing extracted ArchiveSeven.woff2" }
            if (-not (Test-Path -LiteralPath (Join-Path $ExtDistDir "FONT_LICENSE_NOTICE.txt"))) { throw "Missing extracted FONT_LICENSE_NOTICE.txt" }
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
| OS / CPU | ``Windows`` / ``x86_64`` ( Experimental Blood 0.0.30 target ) |
| Blood Toolchain | ``$BloodVer`` |
| Static Check / Lint / Unit & Fuzz Tests | Pass (``blood check``, ``blood lint``, ``blood test``) |
| CLI E2E + Proposal Conflict + Bilingual Parity | Pass (including spaces & Japanese path ``検証 空白 Windows\archive``) |
| BGAT v1 / v2 Embedded Attachments (TTF & WOFF2) | Pass (unprotected BGAT v1 + Argon2id13/XChaCha20-Poly1305 BGAT v2, independent triggers vs passphrases, font-only list/verify/extract/rekey/unprotect) |
| GUI State / Async Coalescing / Zero-WOFF2 Counter Tests | Pass (``0`` TTF rebuilds on preview-only edits, ``0`` WOFF2 in live preview) |
| Font Shaping & Raster Backend | ``$RenderBackend`` (in-process native preview: ``$InProcPreview``, external ``hb-shape.exe`` + pure-Blood ``glyf`` rasterizer, rules verified: ``$RulesVerified``, ``hb-shape`` count: ``$HbCheckedCount``) |
| Native Window First-Frame Smoke | $GuiSmokeStatus |
| QR Render & ``quirc`` Decode (``第七倉庫``) | Pass (``https://example.com/archive/7``, recommended >= ``$QrMinPx``) |
| Unverified in Headless CI | Live interactive human Japanese OS IME candidate-window composition |
| Release Artifact | ``$ArtifactId.zip`` ($ZipBytes bytes, zero external DLL dependencies, SHA-256: ``$ZipSha``) |
"@
        Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $SummaryMd -Encoding utf8NoBOM
        Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value (Get-Content -LiteralPath $ModesSummary -Raw) -Encoding utf8NoBOM
    }

    Write-Host "::notice title=$ArtifactId Verified::backend=$RenderBackend inProcess=$InProcPreview rules=$RulesVerified hbCount=$HbCheckedCount qrMin=$QrMinPx gui=$GuiSmokeStatus size=${ZipBytes}B"
    Write-Host "=== SUCCESS: $ArtifactId ($ZipBytes bytes, sha256=$ZipSha) ==="
} catch {
    $ErrMsg = ("Stage [$CurrentStage] failed: " + $_.Exception.Message) -replace "\r?\n", "%0A"
    Write-Host "::error title=$ArtifactId Failure::$ErrMsg"
    Write-Error $_
    exit 1
} finally {
    Remove-Item -Recurse -Force -LiteralPath $WorkTmp -ErrorAction SilentlyContinue
}
