[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ipaddress] $LanAddress,
    [Parameter(Mandatory)] [string] $LanInterface,
    [Parameter(Mandatory)] [string] $TrustedLan,
    [Parameter(Mandatory)] [string] $GuestNetwork,
    [int] $HostPort = 8080,
    [int] $GuestPort = 8080
)
$ErrorActionPreference = "Stop"
$vmName = "mise-prod"
$switchName = "Default Switch"
if ($LanAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
    $HostPort -lt 1 -or $HostPort -gt 65535 -or $GuestPort -lt 1 -or $GuestPort -gt 65535) {
    throw "Expected an IPv4 LAN address and valid TCP ports."
}
$guestNetworkAddress, $guestPrefixText = $GuestNetwork -split "/", 2
$guestPrefix = [int] $guestPrefixText
if ($guestPrefix -lt 1 -or $guestPrefix -gt 30) { throw "Invalid guest network prefix." }
$guestNetwork = [System.Net.IPAddress]::Parse([string]$guestNetworkAddress)
function Test-IPv4Network([string] $Address, [string] $Network, [int] $Prefix) {
    $addressBytes = [System.Net.IPAddress]::Parse($Address).GetAddressBytes()
    $networkBytes = [System.Net.IPAddress]::Parse($Network).GetAddressBytes()
    if ($addressBytes.Length -ne 4 -or $networkBytes.Length -ne 4) { return $false }
    for ($index = 0; $index -lt 4; $index++) {
        $bits = [Math]::Min(8, [Math]::Max(0, $Prefix - ($index * 8)))
        $mask = if ($bits -eq 0) { 0 } else { [int](256 - [Math]::Pow(2, 8 - $bits)) }
        if (($addressBytes[$index] -band $mask) -ne ($networkBytes[$index] -band $mask)) { return $false }
    }
    return $true
}

$lan = Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias $LanInterface -ErrorAction Stop |
    Where-Object IPAddress -eq $LanAddress
if (-not $lan) { throw "The approved LAN address is not present on the expected interface." }
if ($TrustedLan -notmatch '^\d+\.\d+\.\d+\.\d+/\d+$') { throw "Invalid trusted LAN CIDR." }
$trustedAddress, $trustedPrefixText = $TrustedLan -split "/", 2
$trustedPrefix = [int]$trustedPrefixText
if ($trustedPrefix -lt 1 -or $trustedPrefix -gt 32 -or
    -not (Test-IPv4Network -Address $LanAddress.ToString() -Network $trustedAddress -Prefix $trustedPrefix)) {
    throw "The trusted LAN must be an IPv4 network containing the approved LAN address."
}
$vm = Get-VM -Name $vmName -ErrorAction Stop
if ($vm.State -ne "Running") { throw "mise-prod is not running; refusing to publish its port." }
$adapter = Get-VMNetworkAdapter -VMName $vmName -ErrorAction Stop
if ($adapter.Count -ne 1 -or $adapter.SwitchName -ne $switchName) { throw "mise-prod is not attached only to the existing Default Switch." }
$addresses = @(
    foreach ($candidate in $adapter.IPAddresses) {
        if ($candidate -match '^\d+\.\d+\.\d+\.\d+$' -and (Test-IPv4Network -Address $candidate -Network $guestNetworkAddress -Prefix $guestPrefix)) { $candidate }
    }
)
if ($addresses.Count -ne 1) { throw "Expected exactly one IPv4 address from Hyper-V KVP." }
$guest = [System.Net.IPAddress]::Parse([string]$addresses[0])
$guestBytes = [System.Net.IPAddress]::Parse([string]$addresses[0]).GetAddressBytes()
$networkBytes = [System.Net.IPAddress]::Parse([string]$guestNetwork).GetAddressBytes()
if ($guestBytes.Length -ne 4 -or $networkBytes.Length -ne 4) { throw "Expected an IPv4 guest network." }
$maskBytes = for ($i = 0; $i -lt 4; $i++) {
    $remaining = $guestPrefix - ($i * 8)
    if ($remaining -ge 8) { 255 } elseif ($remaining -le 0) { 0 } else { [int](256 - [math]::Pow(2, 8 - $remaining)) }
}
for ($i = 0; $i -lt 4; $i++) {
    if (($guestBytes[$i] -band $maskBytes[$i]) -ne ($networkBytes[$i] -band $maskBytes[$i])) {
        throw "Guest address is outside the configured Default Switch network."
    }
}

# Refuse to take over a listener belonging to another service. Existing Mise
# targets may use an older guest address, but must remain in the approved guest
# network and use the configured guest port.
$existing = @(
    netsh interface portproxy show v4tov4 | ForEach-Object {
        $fields = ($_ -split '\s+') | Where-Object { $_ }
        if ($fields.Count -eq 4 -and $fields[0] -eq $LanAddress.ToString() -and $fields[1] -eq "$HostPort") {
            ,$fields
        }
    }
)
if ($existing.Count -gt 1) { throw "Multiple portproxy entries match the Mise listener; no changes made." }
if ($existing.Count -eq 1 -and
    ($existing[0][3] -ne "$GuestPort" -or
     -not (Test-IPv4Network -Address $existing[0][2] -Network $guestNetworkAddress -Prefix $guestPrefix))) {
    throw "The requested listener belongs to another portproxy target; no changes made."
}

$firewallName = "Mise production LAN listener"
$rule = Get-NetFirewallRule -DisplayName $firewallName -ErrorAction SilentlyContinue
if ($rule) { Remove-NetFirewallRule -DisplayName $firewallName }
New-NetFirewallRule -DisplayName $firewallName -Direction Inbound -Action Allow -Enabled True `
    -Protocol TCP -LocalAddress $LanAddress -LocalPort $HostPort -RemoteAddress $TrustedLan `
    -InterfaceAlias $LanInterface -Profile Any | Out-Null

if ($existing.Count -eq 0 -or $existing[0][2] -ne $guest.ToString()) {
    if ($existing.Count -eq 1) {
        netsh interface portproxy delete v4tov4 listenaddress=$LanAddress listenport=$HostPort | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Unable to remove the previous Mise portproxy rule." }
    }
    netsh interface portproxy add v4tov4 listenaddress=$LanAddress listenport=$HostPort connectaddress=$guest connectport=$GuestPort | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Unable to install the Mise portproxy rule." }
}
$check = @(netsh interface portproxy show v4tov4 | Select-String "^\s*$([regex]::Escape($LanAddress))\s+$HostPort\s+$([regex]::Escape($guest.ToString()))\s+$GuestPort\s*$")
if ($check.Count -ne 1) { throw "Portproxy rule did not verify; inspect the exact Mise listener." }
Write-Output "Mise LAN listener refreshed: $LanAddress`:$HostPort -> $guest`:$GuestPort via $LanInterface, trusted source $TrustedLan."
