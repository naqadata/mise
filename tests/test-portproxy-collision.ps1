param([Parameter(Mandatory)] [string] $ScriptSource)

# This isolated test shadows every host command used before collision handling.
# It never changes a real firewall or portproxy rule.
function Get-NetIPAddress { [pscustomobject]@{ IPAddress = "10.0.1.118" } }
function Get-VM { [pscustomobject]@{ State = "Running" } }
function Get-VMNetworkAdapter {
    [pscustomobject]@{ Count = 1; SwitchName = "Default Switch"; IPAddresses = @("172.25.234.54") }
}
function Get-NetFirewallRule { $null }
function New-NetFirewallRule { $global:mutated = $true }
function netsh {
    if ($args[0] -eq "interface" -and $args[2] -eq "show") {
        "10.0.1.118 8080 192.168.1.2 1234"
    } else {
        $global:mutated = $true
    }
    $global:LASTEXITCODE = 0
}
$global:mutated = $false
try {
    & ([scriptblock]::Create($ScriptSource)) -LanAddress 10.0.1.118 -LanInterface Ethernet `
        -TrustedLan 10.0.1.0/24 -GuestNetwork 172.25.224.0/20
    throw "Expected collision rejection"
} catch {
    if ($_.Exception.Message -notlike "*another portproxy target*") { throw }
    if ($global:mutated) { throw "Collision changed configuration" }
    Write-Output "Foreign portproxy rejected before mutation"
}
