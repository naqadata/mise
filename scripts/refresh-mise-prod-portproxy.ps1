[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ipaddress] $LanAddress,
    [Parameter(Mandatory)] [string] $LanInterface,
    [Parameter(Mandatory)] [string] $TrustedLan,
    [Parameter(Mandatory)] [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$')] [string] $VmName,
    [string] $GuestSwitchInterface = "vEthernet (Default Switch)",
    [string] $StateFile = (Join-Path $env:ProgramData "Mise\mise-prod-listener.json"),
    [int] $HostPort = 8080,
    [int] $GuestPort = 8080
)
$ErrorActionPreference = "Stop"
$switchName = "Default Switch"
if ($LanAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
    $HostPort -lt 1 -or $HostPort -gt 65535 -or $GuestPort -lt 1 -or $GuestPort -gt 65535) {
    throw "Expected an IPv4 LAN address and valid TCP ports."
}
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

$switchAddresses = @(Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias $GuestSwitchInterface -ErrorAction Stop |
    Where-Object { $_.PrefixLength -ge 1 -and $_.PrefixLength -le 30 })
if ($switchAddresses.Count -ne 1) { throw "Expected exactly one IPv4 address on the Default Switch host interface." }
$guestPrefix = [int]$switchAddresses[0].PrefixLength
$switchBytes = ([System.Net.IPAddress]::Parse([string]$switchAddresses[0].IPAddress)).GetAddressBytes()
$switchNetworkBytes = for ($index = 0; $index -lt 4; $index++) {
    $bits = [Math]::Min(8, [Math]::Max(0, $guestPrefix - ($index * 8)))
    $mask = if ($bits -eq 0) { 0 } else { [int](256 - [Math]::Pow(2, 8 - $bits)) }
    [byte]($switchBytes[$index] -band $mask)
}
$guestNetworkAddress = ([System.Net.IPAddress]::new([byte[]]$switchNetworkBytes)).ToString()
if (-not ((Test-IPv4Network -Address $guestNetworkAddress -Network "10.0.0.0" -Prefix 8) -or
    (Test-IPv4Network -Address $guestNetworkAddress -Network "172.16.0.0" -Prefix 12) -or
    (Test-IPv4Network -Address $guestNetworkAddress -Network "192.168.0.0" -Prefix 16))) {
    throw "Default Switch address is outside RFC1918 space."
}

$lan = Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias $LanInterface -ErrorAction Stop |
    Where-Object { $_.IPAddress.ToString() -eq $LanAddress.ToString() }
if (-not $lan) { throw "The approved LAN address is not present on the expected interface." }
if ($TrustedLan -notmatch '^\d+\.\d+\.\d+\.\d+/\d+$') { throw "Invalid trusted LAN CIDR." }
$trustedAddress, $trustedPrefixText = $TrustedLan -split "/", 2
$trustedPrefix = [int]$trustedPrefixText
if ($trustedPrefix -lt 1 -or $trustedPrefix -gt 32 -or
    -not (Test-IPv4Network -Address $LanAddress.ToString() -Network $trustedAddress -Prefix $trustedPrefix)) {
    throw "The trusted LAN must be an IPv4 network containing the approved LAN address."
}
$firewallName = "Mise production LAN listener"
$previous = $null
if (Test-Path -LiteralPath $StateFile) {
    if ((Get-Item -LiteralPath $StateFile -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Mise listener state must not be a reparse point."
    }
    try { $previous = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json -ErrorAction Stop }
    catch { throw "Mise listener state is invalid; inspect it before refresh." }
    if ($previous.Owner -ne "naqadata/mise" -or $previous.HostPort -ne $HostPort -or
        $previous.GuestPort -ne $GuestPort -or $previous.LanAddress -notmatch '^\d+\.\d+\.\d+\.\d+$') {
        throw "Mise listener state does not match this listener; no changes made."
    }
    if ($previous.PSObject.Properties.Name -contains "GuestAddress" -and
        $previous.GuestAddress -and $previous.GuestAddress -notmatch '^\d+\.\d+\.\d+\.\d+$') {
        throw "Mise listener destination state is invalid; no changes made."
    }
}
function Get-PortProxyEntries([string] $Address) {
    return @(netsh interface portproxy show v4tov4 | ForEach-Object {
        $fields = ($_ -split '\s+') | Where-Object { $_ }
        if ($fields.Count -eq 4 -and $fields[0] -eq $Address -and $fields[1] -eq "$HostPort") { ,$fields }
    })
}
function Test-OwnedPortProxy($Entry, $State) {
    if (-not ($State -and $State.Owner -eq "naqadata/mise" -and
        $State.LanAddress -eq $Entry[0] -and "$($State.HostPort)" -eq $Entry[1] -and
        "$($State.GuestPort)" -eq $Entry[3])) { return $false }
    if ($State.PSObject.Properties.Name -contains "GuestAddress") {
        return $State.GuestAddress -and $State.GuestAddress -eq $Entry[2]
    }
    return $true
}
function Write-MiseListenerState([string] $ListenerAddress, [string] $Destination) {
    $stateDirectory = Split-Path -Parent $StateFile
    New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null
    $temporary = "$StateFile.$PID.tmp"
    [ordered]@{
        Owner = "naqadata/mise"; LanAddress = $ListenerAddress
        HostPort = $HostPort; GuestPort = $GuestPort; GuestAddress = $Destination
    } | ConvertTo-Json -Compress | Set-Content -LiteralPath $temporary -Encoding ascii
    Move-Item -LiteralPath $temporary -Destination $StateFile -Force
}
if ($previous -and -not ($previous.PSObject.Properties.Name -contains "GuestAddress")) {
    $legacy = @(Get-PortProxyEntries -Address $previous.LanAddress)
    if ($legacy.Count -gt 1) { throw "Multiple legacy listener entries found; inspect them manually." }
    $destination = ""
    if ($legacy.Count -eq 1) {
        if (-not (Test-OwnedPortProxy -Entry $legacy[0] -State $previous)) {
            throw "The legacy listener does not match its saved Mise ownership record; no changes made."
        }
        if ($legacy[0][2] -notmatch '^\d+\.\d+\.\d+\.\d+$') {
            throw "The legacy listener destination is invalid; no changes made."
        }
        $destination = $legacy[0][2]
    }
    $previous | Add-Member -NotePropertyName GuestAddress -NotePropertyValue $destination
    Write-MiseListenerState -ListenerAddress $previous.LanAddress -Destination $destination
}
function Disable-MiseListener([string] $Reason) {
    if ($previous) { $matches = @(Get-PortProxyEntries -Address $previous.LanAddress) }
    else { $matches = @() }
    if ($matches.Count -gt 1) { throw "Multiple Mise listeners found while $Reason; inspect them manually." }
    if ($matches.Count -eq 1) {
        if (-not (Test-OwnedPortProxy -Entry $matches[0] -State $previous)) {
            throw "An unowned portproxy entry was preserved while $Reason."
        }
        netsh interface portproxy delete v4tov4 listenaddress=$previous.LanAddress listenport=$HostPort | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not remove the stale Mise listener while $Reason." }
    }
    $ownedFirewall = Get-NetFirewallRule -DisplayName $firewallName -ErrorAction SilentlyContinue
    if ($ownedFirewall) { $ownedFirewall | Remove-NetFirewallRule }
}
$vm = Get-VM -Name $vmName -ErrorAction Stop
if ($vm.State -ne "Running") {
    Disable-MiseListener "the guest is not running"
    throw "mise-prod is not running; the exact Mise listener was removed."
}
$adapter = Get-VMNetworkAdapter -VMName $vmName -ErrorAction Stop
if ($adapter.Count -ne 1 -or $adapter.SwitchName -ne $switchName) {
    Disable-MiseListener "the guest is not attached to the existing Default Switch"
    throw "mise-prod is not attached only to the existing Default Switch; the exact Mise listener was removed."
}
$addresses = @(
    foreach ($candidate in $adapter.IPAddresses) {
        if ($candidate -match '^\d+\.\d+\.\d+\.\d+$' -and (Test-IPv4Network -Address $candidate -Network $guestNetworkAddress -Prefix $guestPrefix)) { $candidate }
    }
)
if ($addresses.Count -ne 1) {
    Disable-MiseListener "the current guest address is unavailable or outside the live Default Switch subnet"
    throw "Expected exactly one IPv4 address from Hyper-V KVP; the exact Mise listener was removed."
}
$guest = [System.Net.IPAddress]::Parse([string]$addresses[0])
$guestBytes = [System.Net.IPAddress]::Parse([string]$addresses[0]).GetAddressBytes()
$networkBytes = [System.Net.IPAddress]::Parse([string]$guestNetworkAddress).GetAddressBytes()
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

# The exact LAN address/port is the Mise listener. Replace any old guest target
# there after KVP confirms the current guest is in the live Default Switch subnet.
$existing = @(
    netsh interface portproxy show v4tov4 | ForEach-Object {
        $fields = ($_ -split '\s+') | Where-Object { $_ }
        if ($fields.Count -eq 4 -and $fields[0] -eq $LanAddress.ToString() -and $fields[1] -eq "$HostPort") {
            ,$fields
        }
    }
)
if ($existing.Count -gt 1) { throw "Multiple portproxy entries match the Mise listener; no changes made." }
if ($existing.Count -eq 1 -and -not (Test-OwnedPortProxy -Entry $existing[0] -State $previous)) {
    throw "An existing portproxy entry is not recorded as Mise-owned; no changes made."
}
if ($existing.Count -eq 1 -and $existing[0][3] -ne "$GuestPort") {
    throw "The requested listener uses an unexpected guest port; no changes made."
}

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
if ($previous -and $previous.LanAddress -ne $LanAddress.ToString()) {
    $old = @(Get-PortProxyEntries -Address $previous.LanAddress)
    if ($old.Count -eq 1) {
        if (-not (Test-OwnedPortProxy -Entry $old[0] -State $previous)) {
            throw "The previous listener entry is not recorded as Mise-owned; it was preserved."
        }
        netsh interface portproxy delete v4tov4 listenaddress=$previous.LanAddress listenport=$HostPort | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Unable to remove the previously recorded Mise listener." }
    }
    if ($old.Count -gt 1) { throw "Multiple previously recorded listeners found; inspect them manually." }
}
Write-MiseListenerState -ListenerAddress $LanAddress.ToString() -Destination $guest.ToString()
Write-Output "Mise LAN listener refreshed: $LanAddress`:$HostPort -> $guest`:$GuestPort via $LanInterface, trusted source $TrustedLan."
