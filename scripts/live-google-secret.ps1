param(
    [Parameter(Mandatory)] [string] $Account,
    [string] $Guests = "",
    [string] $Identifier = "",
    [string] $Repo = "Guck111/calm-calendar",
    [string] $Gh = "C:\Program Files\GitHub CLI\gh.exe",
    [switch] $Check
)
$ErrorActionPreference = "Stop"
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$PSNativeCommandUseErrorActionPreference = $false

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
[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool CredEnumerateW(string filter, int flags, out int count, out IntPtr credentials);
public class SignIn { public string Target; public DateTime Written; }
public static SignIn[] SignIns(string filter) {
    int count; IntPtr list;
    if (!CredEnumerateW(filter, 0, out count, out list)) return new SignIn[0];
    try {
        var found = new SignIn[count];
        for (int i = 0; i < count; i++) {
            var c = (Credential)Marshal.PtrToStructure(Marshal.ReadIntPtr(list, i * IntPtr.Size), typeof(Credential));
            found[i] = new SignIn { Target = c.TargetName, Written = DateTime.FromFileTimeUtc(c.LastWritten) };
        }
        return found;
    } finally { CredFree(list); }
}
'@

$prefix = "google-refresh-token:$($Account.ToLowerInvariant())."
$signIns = @([LiveGoogle.Credentials]::SignIns("$prefix*") | Sort-Object Written -Descending | ForEach-Object { [pscustomobject]@{ Build = $_.Target.Substring($prefix.Length); Written = $_.Written } })
if (-not $signIns) { throw "No build on this computer has a sign-in of ${Account}: sign in to it first in the build the live checks use" }
$listed = ($signIns | ForEach-Object { "$($_.Build) (signed in $($_.Written.ToString('yyyy-MM-dd HH:mm', [cultureinfo]::InvariantCulture)) UTC)" }) -join ", "
if (-not $Identifier) {
    $own = @($signIns | Where-Object { -not $_.Build.EndsWith(".check") })
    if (-not $own) { throw "Only the acceptance build has a sign-in of ${Account}: $listed. Its sign-out revokes the CI token; sign in to a build of its own" }
    $Identifier = $own[0].Build
    "Builds with a sign-in of ${Account}: $listed; using the newest outside the acceptance build, $Identifier"
}
$blob = [LiveGoogle.Credentials]::Read("$prefix$Identifier")
if (-not $blob) { throw "No sign-in of $Account in the build $Identifier; builds that have one: $listed; signing out of the account in any build with a client of the release project revokes the CI token" }
$utf16 = $blob.Length % 2 -eq 0 -and @(for ($i = 1; $i -lt $blob.Length; $i += 2) { if ($blob[$i]) { $i } }).Count -eq 0
$token = $(if ($utf16) { [Text.Encoding]::Unicode.GetString($blob) } else { [Text.Encoding]::UTF8.GetString($blob) }).Trim()
$blob = $null

if ($Check) {
    "Found the sign-in of $Account in $Identifier; it looks like a Google refresh token: $($token.StartsWith('1//'))"
    return
}

if (-not $Guests) { throw "Give -Guests: test account 2, the guest the live checks may add" }

function Invoke-Gh([string] $Step, [string[]] $Arguments, [string] $Piped) {
    $output = if ($Piped) { $Piped | & $Gh @Arguments } else { & $Gh @Arguments }
    if ($LASTEXITCODE) { throw "gh could not $Step (exit code $LASTEXITCODE); the steps after it were not done" }
    $output
}

$environment = "repos/$Repo/environments/live-google"
Invoke-Gh "create the environment live-google" @("api", "--method", "PUT", $environment, "-F", "deployment_branch_policy[protected_branches]=false", "-F", "deployment_branch_policy[custom_branch_policies]=true") | Out-Null
$branches = Invoke-Gh "read the branches of live-google" @("api", "$environment/deployment-branch-policies", "--jq", ".branch_policies[].name")
if ($branches -notcontains "main") { Invoke-Gh "let main use live-google" @("api", "--method", "POST", "$environment/deployment-branch-policies", "-f", "name=main", "-f", "type=branch") | Out-Null }

Invoke-Gh "set CALM_LIVE_REFRESH_TOKEN" @("secret", "set", "CALM_LIVE_REFRESH_TOKEN", "--env", "live-google", "--repo", $Repo) $token
$token = $null
Invoke-Gh "set CALM_LIVE_ACCOUNT" @("secret", "set", "CALM_LIVE_ACCOUNT", "--env", "live-google", "--repo", $Repo, "--body", $Account)
Invoke-Gh "set CALM_LIVE_GUESTS" @("secret", "set", "CALM_LIVE_GUESTS", "--env", "live-google", "--repo", $Repo, "--body", $Guests)
"The environment live-google of $Repo has the sign-in of $Account from $Identifier; only main can use it, and signing out of $Account in any build with a client of the release project revokes it"
