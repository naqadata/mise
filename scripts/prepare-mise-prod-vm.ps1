[CmdletBinding(SupportsShouldProcess = $true)]
param([Parameter(Mandatory)] [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$')] [string] $VmName)

$ErrorActionPreference = "Stop"
$name = $VmName
$switchName = "Default Switch"
$ownerPattern = '^Managed by naqadata/mise MISE-51$'

if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
    throw "Hyper-V PowerShell cmdlets are unavailable on this host."
}

$switch = Get-VMSwitch -Name $switchName -ErrorAction Stop
if ($switch.SwitchType -ne "Internal" -or -not $switch.AllowManagementOS) {
    throw "The existing Default Switch differs from the reviewed internal switch; no changes made."
}

$vm = Get-VM -Name $name -ErrorAction Stop
if ($vm.State -ne "Off") {
    throw "$name must be powered off before its adapter is prepared."
}
if ($vm.Generation -ne 2 -or $vm.Notes -notmatch $ownerPattern) {
    throw "$name does not match the expected Mise-owned Generation 2 VM; no changes made."
}

$processors = Get-VMProcessor -VMName $name
$memory = Get-VMMemory -VMName $name
$disks = @(Get-VMHardDiskDrive -VMName $name)
$adapters = @(Get-VMNetworkAdapter -VMName $name)
if ($processors.Count -ne 2 -or -not $memory.DynamicMemoryEnabled -or
    $memory.Minimum -ne 2GB -or $memory.Maximum -ne 4GB) {
    throw "$name CPU or dynamic-memory allocation differs from the reviewed configuration."
}
if ($disks.Count -ne 1 -or $adapters.Count -ne 1) {
    throw "$name must have exactly one dedicated disk and one network adapter."
}

$vhd = Get-VHD -Path $disks[0].Path -ErrorAction Stop
if ($vhd.VhdType -ne "Dynamic" -or $vhd.Size -lt 40GB -or $vhd.Size -gt 60GB) {
    throw "$name disk is not the expected 40–60 GiB dynamic VHDX."
}
if ($adapters[0].SwitchName -and $adapters[0].SwitchName -ne $switchName) {
    throw "$name is attached to another switch; refusing to change its assignment."
}

if ($adapters[0].SwitchName -eq $switchName) {
    Write-Output "$name is powered off and already attached to the existing Default Switch. No changes made."
    return
}

if ($PSCmdlet.ShouldProcess($name, "Connect its existing adapter to the existing Default Switch")) {
    Connect-VMNetworkAdapter -VMNetworkAdapter $adapters[0] -SwitchName $switchName
    $connected = Get-VMNetworkAdapter -VMName $name
    if ($connected.SwitchName -ne $switchName) {
        throw "Adapter attachment did not verify; leave the VM powered off and inspect it."
    }
    Write-Output "$name remains powered off; its existing adapter is attached to the existing Default Switch."
}
