[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string] $StorageRoot,

    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string] $SwitchName,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[0-9A-Fa-f]{12}$')]
    [string] $StaticMacAddress,

    [switch] $Provision
)

$ErrorActionPreference = "Stop"
$name = "mise-prod"
$ownerNote = "Managed by naqadata/mise MISE-51"
$minimumFreeMemory = 6GB
$minimumFreeDisk = 70GB
$startupMemory = 2GB
$maximumMemory = 4GB
$diskSize = 60GB
$staticMac = $StaticMacAddress.ToUpperInvariant()

if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
    throw "Hyper-V PowerShell cmdlets are unavailable on this host."
}
if (-not (Test-Path -LiteralPath $StorageRoot -PathType Container)) {
    throw "StorageRoot must be an existing directory on the selected host volume."
}

$switch = Get-VMSwitch -Name $SwitchName -ErrorAction Stop
if ($switch.SwitchType -ne "External") {
    throw "The selected switch is not External. A direct LAN-only guest path has not been established; refusing to provision."
}
if (-not $switch.AllowManagementOS) {
    throw "The selected External switch does not preserve management OS connectivity; refusing to provision."
}
$physicalAdapter = Get-NetAdapter -Physical | Where-Object {
    $_.InterfaceDescription -eq $switch.NetAdapterInterfaceDescription
} | Select-Object -First 1
if (-not $physicalAdapter -or $physicalAdapter.Status -ne "Up") {
    throw "The selected switch is not bound to an Up physical adapter; refusing to provision."
}

$os = Get-CimInstance Win32_OperatingSystem
$logicalProcessors = (Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
$availableMemory = [int64] $os.FreePhysicalMemory * 1KB
$volume = Get-Volume -FilePath $StorageRoot -ErrorAction Stop

if ($logicalProcessors -lt 2) {
    throw "The host has fewer than two logical processors."
}
if ($availableMemory -lt $minimumFreeMemory) {
    throw "The host has less than 6 GiB available memory."
}
if ($volume.SizeRemaining -lt $minimumFreeDisk) {
    throw "The selected volume has less than 70 GiB free."
}

$vmPath = Join-Path $StorageRoot $name
$vhdPath = Join-Path $vmPath "$name.vhdx"
$existing = Get-VM -Name $name -ErrorAction SilentlyContinue

if ($existing) {
    if ($existing.Notes -ne $ownerNote) {
        throw "A VM named $name already exists without the Mise ownership marker; no changes were made."
    }
    $adapter = Get-VMNetworkAdapter -VMName $name
    $disk = Get-VMHardDiskDrive -VMName $name
    $memory = Get-VMMemory -VMName $name
    $processor = Get-VMProcessor -VMName $name
    $vhd = Get-VHD -Path $disk.Path
    $matches = $existing.Generation -eq 2 -and
        $processor.Count -eq 2 -and
        $memory.DynamicMemoryEnabled -and
        $memory.Minimum -eq 2GB -and
        $memory.Maximum -eq 4GB -and
        $adapter.Count -eq 1 -and
        $adapter.SwitchName -eq $SwitchName -and
        $adapter.MacAddress.Replace("-", "").ToUpperInvariant() -eq $staticMac -and
        $disk.Count -eq 1 -and
        $disk.Path -eq $vhdPath -and
        $vhd.VhdType -eq "Dynamic" -and
        $vhd.Size -eq $diskSize
    if (-not $matches) {
        throw "The Mise-owned VM differs from the reviewed configuration; no changes were made. Inspect it before making any adjustment."
    }
    Write-Output "mise-prod already matches the reviewed VM configuration; no changes made."
    return
}

if (-not $Provision) {
    Write-Output "Preflight passed: 2 vCPU, 2–4 GiB dynamic memory, 60 GiB dynamic disk, Gen 2 Ubuntu guest, and the selected External switch."
    Write-Output "No VM or disk was created. Re-run with -Provision only after the network path and storage location have owner approval."
    return
}

if (Test-Path -LiteralPath $vmPath) {
    throw "The dedicated VM directory already exists without an owned VM; no files were changed. Inspect it before retrying."
}

if ($PSCmdlet.ShouldProcess($name, "Create dedicated Hyper-V VM and dynamic VHDX")) {
    $null = New-Item -ItemType Directory -Path $vmPath
    try {
        $null = New-VHD -Path $vhdPath -Dynamic -SizeBytes $diskSize
        $null = New-VM -Name $name -Generation 2 -MemoryStartupBytes $startupMemory `
            -VHDPath $vhdPath -Path $vmPath -SwitchName $SwitchName
        Set-VMNetworkAdapter -VMName $name -StaticMacAddress $staticMac
        Set-VM -Name $name -Notes $ownerNote -AutomaticStartAction Nothing `
            -AutomaticStopAction ShutDown -AutomaticCheckpointsEnabled $false
        Set-VMProcessor -VMName $name -Count 2
        Set-VMMemory -VMName $name -DynamicMemoryEnabled $true `
            -MinimumBytes 2GB -StartupBytes $startupMemory -MaximumBytes $maximumMemory
        Set-VMFirmware -VMName $name -EnableSecureBoot On `
            -SecureBootTemplate MicrosoftUEFICertificateAuthority
        Write-Output "Created mise-prod powered off with a dedicated VHDX and no host-folder mounts. Attach Ubuntu 24.04 LTS installation media using Hyper-V Manager or Set-VMDvdDrive, then install the guest OS."
    }
    catch {
        Write-Error "Provisioning stopped. No existing VM or storage was removed. Inspect $vmPath before retrying."
        throw
    }
}
