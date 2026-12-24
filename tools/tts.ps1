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
    @('tv_murmur', $david, 0, 'In other news tonight, the council has approved the new plan for the riverside park. Work is expected to begin early next year and finish before the summer.'),
    # Two-way conversation test (tools/make_dialogue.py). "u" is the wearer of the device.
    @('enrol_u', $zira, 0, 'This is my own voice. I am reading this sentence so that the device can learn how I sound and leave my speech out.'),
    @('dlg_a1', $david, 0, 'Hi, are you ready to go? The taxi is waiting outside.'),
    @('dlg_u1', $zira, 0, 'Almost. I just need to find my keys.'),
    @('dlg_a2', $david, 0, 'They are on the kitchen table, right next to your phone.'),
    @('dlg_u2', $zira, 0, 'Oh, thank you, I can see them now.'),
    @('dlg_b1', $david, 0, 'Please do not forget the tickets for the concert tonight.'),
    @('dlg_u3', $zira, 0, 'I already have them in my bag.'),
    @('dlg_a3', $david, 0, 'Great. Then we should leave before the traffic gets worse.')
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
