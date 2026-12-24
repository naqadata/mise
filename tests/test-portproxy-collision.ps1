param([Parameter(Mandatory)] [string] $ScriptSource)

# This isolated test shadows every host command used before collision handling.
# It never changes a real firewall or portproxy rule.
function Get-NetIPAddress {
    param([string] $InterfaceAlias)
    if ($InterfaceAlias -eq "Ethernet") { [pscustomobject]@{ IPAddress = [ipaddress]"10.0.1.118" } }
    else { [pscustomobject]@{ IPAddress = [ipaddress]"172.25.224.1"; PrefixLength = 20 } }
}
function Get-VM { [pscustomobject]@{ State = "Running" } }
function Get-VMNetworkAdapter {
    $address = if ($env:MISE_TEST_INVALID_GUEST -eq "1") { "10.0.1.218" } else { "172.25.234.54" }
    [pscustomobject]@{ Count = 1; SwitchName = "Default Switch"; IPAddresses = @($address) }
}
function Get-NetFirewallRule { $null }
function New-NetFirewallRule { $global:mutated = $true }
$global:target = "10.0.1.118 8080 192.168.1.2 8080"
$global:unrelated = "0.0.0.0 8765 169.254.83.107 8765"
function netsh {
    if ($args[0] -eq "interface" -and $args[2] -eq "show") {
        $global:target
        $global:unrelated
    } else {
        $global:mutated = $true
        if ($args[2] -eq "delete") { $global:target = "" }
        if ($args[2] -eq "add") {
            $global:target = "10.0.1.118 8080 172.25.234.54 8080"
        }
    }
    $global:LASTEXITCODE = 0
}
$global:mutated = $false
$state = Join-Path $env:TEMP "mise-portproxy-regression-$PID.json"
try {
    & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.0.1.118 -LanInterface Ethernet `
        -TrustedLan 10.0.1.0/24 -StateFile $state
    if (-not (Test-Path $state)) { throw "Listener ownership state was not recorded" }
} finally {
    Remove-Item -LiteralPath $state -Force -ErrorAction SilentlyContinue
}
if (-not $global:mutated -or $global:target -ne "10.0.1.118 8080 172.25.234.54 8080") {
    throw "Stale exact Mise listener was not replaced with the current guest address"
}
if ($global:unrelated -ne "0.0.0.0 8765 169.254.83.107 8765") { throw "Unrelated portproxy was modified" }
Write-Output "Stale exact Mise listener was replaced with the current subnet address"

$global:target = "10.0.1.118 8080 192.168.1.2 8080"
$env:MISE_TEST_INVALID_GUEST = "1"
try {
    try {
        & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.0.1.118 -LanInterface Ethernet `
            -TrustedLan 10.0.1.0/24 -StateFile $state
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
