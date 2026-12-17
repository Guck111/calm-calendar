param(
    [Parameter(Mandatory)] [string] $Account,
    [string] $Guests = "",
    [string] $Identifier = "com.arseni.calmcalendar.live",
    [string] $Repo = "Guck111/calm-calendar",
    [string] $Gh = "C:\Program Files\GitHub CLI\gh.exe",
    [switch] $Check
)
$ErrorActionPreference = "Stop"

Add-Type -Namespace LiveGoogle -Name Credentials -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct Credential {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int BlobSize; public IntPtr Blob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
}
[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
[DllImport("advapi32.dll")]
public static extern void CredFree(IntPtr credential);
public static byte[] Read(string target) {
    IntPtr found;
    if (!CredReadW(target, 1, 0, out found)) return null;
    try {
        var c = (Credential)Marshal.PtrToStructure(found, typeof(Credential));
        var blob = new byte[c.BlobSize];
        Marshal.Copy(c.Blob, blob, 0, c.BlobSize);
        return blob;
    } finally { CredFree(found); }
}
'@

$target = "google-refresh-token:$($Account.ToLowerInvariant()).$Identifier"
$blob = [LiveGoogle.Credentials]::Read($target)
if (-not $blob) { throw "No sign-in of $Account in the build $Identifier on this computer: sign in there first" }
$utf16 = $blob.Length % 2 -eq 0 -and @(for ($i = 1; $i -lt $blob.Length; $i += 2) { if ($blob[$i]) { $i } }).Count -eq 0
$token = $(if ($utf16) { [Text.Encoding]::Unicode.GetString($blob) } else { [Text.Encoding]::UTF8.GetString($blob) }).Trim()
$blob = $null

if ($Check) {
    "Found the sign-in of $Account in $Identifier; it looks like a Google refresh token: $($token.StartsWith('1//'))"
    return
}

if (-not $Guests) { throw "Give -Guests: the test group the live checks may add as a guest" }

$environment = "repos/$Repo/environments/live-google"
'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' | & $Gh api --method PUT $environment --input - | Out-Null
$branches = & $Gh api "$environment/deployment-branch-policies" --jq '.branch_policies[].name'
if ($branches -notcontains "main") { & $Gh api --method POST "$environment/deployment-branch-policies" -f name=main -f type=branch | Out-Null }

$token | & $Gh secret set CALM_LIVE_REFRESH_TOKEN --env live-google --repo $Repo
$token = $null
& $Gh secret set CALM_LIVE_ACCOUNT --env live-google --repo $Repo --body $Account
& $Gh secret set CALM_LIVE_GUESTS --env live-google --repo $Repo --body $Guests
"The environment live-google of $Repo has the sign-in of $Account; only main can use it"
