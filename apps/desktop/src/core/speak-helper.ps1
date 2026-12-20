$ErrorActionPreference = 'Stop'
$synth = $null
try {
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $voice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
  if ($voice) { $synth.SelectVoice($voice.VoiceInfo.Name) }
  $synth.Rate = 0
  [Console]::Out.WriteLine('READY')
  [Console]::Out.Flush()
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line -eq '__QUIT__') { break }
    if (-not $line) { continue }
    try {
      $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($line))
      $synth.SpeakAsyncCancelAll()
      $synth.SpeakAsync($text) | Out-Null
    } catch {
      # Ignore a single failed utterance; keep the warm voice loop alive.
    }
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
} finally {
  if ($synth) {
    try { $synth.Dispose() } catch {}
  }
}
