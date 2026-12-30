param([Parameter(Mandatory)] [string] $ScriptSource)

# This isolated test shadows every host command used before collision handling.
# It never changes a real firewall or portproxy rule.
function Get-NetIPAddress {
    param([string] $AddressFamily, [string] $InterfaceAlias, [string] $ErrorAction)
    if ($InterfaceAlias -eq "Ethernet") { [pscustomobject]@{ IPAddress = [ipaddress]"10.88.0.10" } }
    else { [pscustomobject]@{ IPAddress = [ipaddress]"172.30.64.1"; PrefixLength = 20 } }
}
function Get-VM { param([string] $Name, [string] $ErrorAction); [pscustomobject]@{ State = "Running" } }
function Get-VMNetworkAdapter {
    param([string] $VMName, [string] $ErrorAction)
    $address = if ($env:MISE_TEST_INVALID_GUEST -eq "1") { "10.88.0.20" } else { "172.30.74.54" }
    [pscustomobject]@{ Count = 1; SwitchName = "Default Switch"; IPAddresses = @($address) }
}
function Get-NetFirewallRule { param([string] $DisplayName, [string] $ErrorAction); $null }
function New-NetFirewallRule {
    param([string] $DisplayName, [string] $Direction, [string] $Action, [string] $Enabled,
        [string] $Protocol, [ipaddress] $LocalAddress, [int] $LocalPort, [string] $RemoteAddress,
        [string] $InterfaceAlias, [string] $Profile)
    $global:mutated = $true
}
$global:target = "10.88.0.10 8080 192.168.1.2 8080"
$global:unrelated = "0.0.0.0 8765 169.254.83.107 8765"
function netsh {
    if ($args[0] -eq "interface" -and $args[2] -eq "show") {
        $global:target
        $global:unrelated
    } else {
        $global:mutated = $true
        if ($args[2] -eq "delete") { $global:target = "" }
        if ($args[2] -eq "add") {
            $global:target = "10.88.0.10 8080 172.30.74.54 8080"
        }
    }
    $global:LASTEXITCODE = 0
}
$global:mutated = $false
$state = Join-Path $env:TEMP "mise-portproxy-regression-$PID.json"
[ordered]@{ Owner = "naqadata/mise"; LanAddress = "10.88.0.10"; HostPort = 8080; GuestPort = 8080 } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $state -Encoding ascii
try {
    & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.88.0.10 -LanInterface Ethernet `
        -TrustedLan 10.88.0.0/24 -VmName cookbook-vm -StateFile $state
    if (-not (Test-Path $state)) { throw "Listener ownership state was not recorded" }
    if ((Get-Content -LiteralPath $state -Raw | ConvertFrom-Json).GuestAddress -ne "172.30.74.54") {
        throw "The ownership record did not persist the new destination address"
    }
} finally {
    Remove-Item -LiteralPath $state -Force -ErrorAction SilentlyContinue
}
if (-not $global:mutated -or $global:target -ne "10.88.0.10 8080 172.30.74.54 8080") {
    throw "Stale exact Mise listener was not replaced with the current guest address"
}
if ($global:unrelated -ne "0.0.0.0 8765 169.254.83.107 8765") { throw "Unrelated portproxy was modified" }
Write-Output "Stale exact Mise listener was replaced with the current subnet address"

$global:target = "10.88.0.10 8080 192.168.1.2 8080"
[ordered]@{ Owner = "naqadata/mise"; LanAddress = "10.88.0.10"; HostPort = 8080; GuestPort = 8080 } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $state -Encoding ascii
$env:MISE_TEST_INVALID_GUEST = "1"
try {
    try {
        & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.88.0.10 -LanInterface Ethernet `
            -TrustedLan 10.88.0.0/24 -VmName cookbook-vm -StateFile $state
        throw "Expected out-of-subnet guest rejection"
    } catch {
        if ($_.Exception.Message -notlike "*listener was removed*") { throw }
    }
} finally {
    Remove-Item Env:MISE_TEST_INVALID_GUEST -ErrorAction SilentlyContinue
}
if ($global:target) { throw "Out-of-subnet guest left a stale Mise portproxy active" }
if ($global:unrelated -ne "0.0.0.0 8765 169.254.83.107 8765") { throw "Invalid guest cleanup changed an unrelated portproxy" }
Write-Output "Out-of-subnet guest removed only the stale Mise listener"

$global:target = "10.88.0.10 8080 192.168.1.2 8080"
[ordered]@{ Owner = "naqadata/mise"; LanAddress = "10.88.0.10"; HostPort = 8080; GuestPort = 8080; GuestAddress = "192.168.1.99" } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $state -Encoding ascii
$global:mutated = $false
$env:MISE_TEST_INVALID_GUEST = "1"
try {
    & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.88.0.10 -LanInterface Ethernet `
        -TrustedLan 10.88.0.0/24 -VmName cookbook-vm -StateFile $state
} catch {
    if ($_.Exception.Message -notlike "*unowned portproxy entry was preserved*") { throw }
} finally {
    Remove-Item Env:MISE_TEST_INVALID_GUEST -ErrorAction SilentlyContinue
}
if ($global:target -ne "10.88.0.10 8080 192.168.1.2 8080") { throw "Unowned portproxy was deleted" }
if ($global:mutated) { throw "Refresh mutated firewall or proxy state without ownership evidence" }
Write-Output "Unowned stale portproxy was preserved during invalid guest cleanup"

$global:target = "10.88.0.10 8080 192.168.1.2 8081"
[ordered]@{ Owner = "naqadata/mise"; LanAddress = "10.88.0.10"; HostPort = 8080; GuestPort = 8080 } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $state -Encoding ascii
$global:mutated = $false
$env:MISE_TEST_INVALID_GUEST = "1"
try {
    & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.88.0.10 -LanInterface Ethernet `
        -TrustedLan 10.88.0.0/24 -VmName cookbook-vm -StateFile $state
} catch {
    if ($_.Exception.Message -notlike "*legacy listener does not match*") { throw }
} finally {
    Remove-Item Env:MISE_TEST_INVALID_GUEST -ErrorAction SilentlyContinue
}
if ($global:target -ne "10.88.0.10 8080 192.168.1.2 8081") { throw "Unrelated legacy portproxy was adopted or deleted" }
if ($global:mutated) { throw "Legacy ownership migration changed an unrelated listener" }
Write-Output "Legacy ownership migration rejected a mismatched guest port"

$global:target = "10.88.0.10 8080 192.168.1.2 8080"
Remove-Item -LiteralPath $state -Force
$global:mutated = $false
try {
    & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.88.0.10 -LanInterface Ethernet `
        -TrustedLan 10.88.0.0/24 -VmName cookbook-vm -StateFile $state
    throw "Expected unowned portproxy collision"
} catch {
    if ($_.Exception.Message -notlike "*not recorded as Mise-owned*") { throw }
}
if ($global:target -ne "10.88.0.10 8080 192.168.1.2 8080") { throw "Unowned portproxy collision was replaced" }
if ($global:mutated) { throw "Refresh mutated firewall or proxy state after an unowned collision" }
Write-Output "Unowned portproxy collision was preserved"
