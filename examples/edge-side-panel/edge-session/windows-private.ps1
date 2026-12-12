# Windows PowerShell 5.1. Create with the DACL already applied, never chmod-after-write.
$ErrorActionPreference = 'Stop'
try {
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    if ($local -notmatch '^[A-Za-z]:\\') { throw 'local disk required' }
    $drive = [IO.DriveInfo]::new($local.Substring(0,3))
    if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { throw 'local NTFS required' }
    $root = [IO.Path]::Combine($local, 'PopEdgeSession-v1')
    for ($dir = [IO.DirectoryInfo]::new($local); $null -ne $dir; $dir = $dir.Parent) {
        if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'redirected profile' }
    }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
    $info = [IO.DirectoryInfo]::new($root)
    if (-not $info.Exists) { $info.Create($acl) }
    $info.Refresh()
    if (-not $info.Exists -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'unsafe state directory' }
    $actual = $info.GetAccessControl()
    $rules = @($actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if (-not $actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or $rules.Count -ne 1) { throw 'untrusted state directory' }
    $rule = $rules[0]
    if ($rule.IdentityReference.Value -ne $sid.Value -or $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl' -or $rule.InheritanceFlags -ne $inherit -or $rule.PropagationFlags -ne 'None') { throw 'unexpected ACL' }
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::Write($root)
} catch { exit 1 }
