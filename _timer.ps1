$end = (Get-Date).Date.AddDays(1).AddHours(6).AddMinutes(40)
while ((Get-Date) -lt $end) { Start-Sleep -Seconds 60 }
Write-Output 'TIME UP 06:40'
