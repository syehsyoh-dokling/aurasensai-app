# Generates the synthetic speech stems used by the demo scenes.
# Uses the Windows built-in voices, so the clips carry no third-party audio licence.
# Run from the project root:  powershell -File tools/tts.ps1
Add-Type -AssemblyName System.Speech

$outDir = Join-Path $PSScriptRoot 'out\tts'
New-Item -ItemType Directory -Force $outDir | Out-Null

$david = 'Microsoft David Desktop'
$zira = 'Microsoft Zira Desktop'

$lines = @(
    @('cafe_talker', $zira, 0, 'I am so glad you could make it today. The doctor said the results look good, and the next appointment is on Thursday at three o''clock. Shall we order some coffee first?'),
    @('street_talker', $david, 0, 'The bus stop is just across the road, next to the pharmacy. Wait for the green light, then turn left at the corner. It is about a five minute walk.'),
    @('home_talker', $zira, 0, 'Dinner will be ready in about ten minutes. Could you set the table, please?'),
    @('babble_1', $david, 1, 'We went up to the mountains last weekend and the weather was perfect the whole time, so we stayed an extra night.'),
    @('babble_2', $zira, -1, 'I told her the meeting moved to Friday, but nobody updated the calendar, so half the team showed up anyway.'),
    @('babble_3', $david, -2, 'Two flat whites and one slice of the lemon cake, please. Oh, and could we have some water for the table?'),
    @('babble_4', $zira, 2, 'My brother just started a new job in the city, and he takes the early train every single morning now.'),
    @('tv_murmur', $david, 0, 'In other news tonight, the council has approved the new plan for the riverside park. Work is expected to begin early next year and finish before the summer.')
)

$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)

foreach ($line in $lines) {
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $synth.SelectVoice($line[1])
    $synth.Rate = $line[2]
    $path = Join-Path $outDir ($line[0] + '.wav')
    $synth.SetOutputToWaveFile($path, $format)
    $synth.Speak($line[3])
    $synth.Dispose()
    Write-Output ('wrote ' + $path)
}
