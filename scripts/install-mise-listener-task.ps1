[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ipaddress] $LanAddress,
    [Parameter(Mandatory)] [string] $LanInterface,
    [Parameter(Mandatory)] [string] $TrustedLan,
    [Parameter(Mandatory)] [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$')] [string] $VmName,
    [string] $GuestSwitchInterface = "vEthernet (Default Switch)"
)
$ErrorActionPreference = "Stop"
if (-not [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Run from an elevated PowerShell session."
}
$root = Join-Path $env:ProgramData "Mise"
New-Item -ItemType Directory -Path $root -Force | Out-Null
$source = Join-Path $PSScriptRoot "refresh-mise-prod-portproxy.ps1"
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Listener refresh script is missing." }
$installed = Join-Path $root "refresh-mise-prod-portproxy.ps1"
Copy-Item -LiteralPath $source -Destination "$installed.new" -Force
Move-Item -LiteralPath "$installed.new" -Destination $installed -Force
$arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$installed`" -LanAddress $($LanAddress.ToString()) -LanInterface `"$LanInterface`" -TrustedLan $TrustedLan -VmName `"$VmName`" -GuestSwitchInterface `"$GuestSwitchInterface`" -StateFile `"$(Join-Path $root 'mise-prod-listener.json')`""
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument $arguments
$startup = New-ScheduledTaskTrigger -AtStartup -RandomDelay (New-TimeSpan -Minutes 1)
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) `
    -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskPath "\Mise\" -TaskName "Refresh production LAN listener" `
    -Action $action -Trigger @($startup, $repeat) -Settings $settings -Principal $principal -Force | Out-Null
Write-Output "Registered the Mise LAN listener refresh task."
