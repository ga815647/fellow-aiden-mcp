# End-to-end test for the deployed (or local) Fellow Aiden MCP server.
# Runs the full MCP streamable-HTTP handshake, lists tools, then calls a tool.
#
# Authentication is read in-process from MCP_AUTH_TOKEN in the process environment,
# or from MCP_AUTH_TOKEN in a gitignored .dev.vars file. Never pass a token as a CLI argument.
#
# Usage:
#   ./test-tool.ps1 -Url "http://127.0.0.1:8787/mcp" -ValidateOnly
#   ./test-tool.ps1 -Url "https://fellow-aiden-mcp.<subdomain>.workers.dev/mcp" -ValidateOnly
#
# -ValidateOnly calls validate_aiden_profile instead (no Fellow API call, no real profile created).

param(
	[Parameter(Mandatory = $true)][string]$Url,
	[string]$DevVarsPath = ".dev.vars",
	[switch]$ValidateOnly
)

$ErrorActionPreference = "Stop"
$proto = "2025-03-26"
$token = [Environment]::GetEnvironmentVariable("MCP_AUTH_TOKEN", "Process")

if ([string]::IsNullOrWhiteSpace($token) -and (Test-Path -LiteralPath $DevVarsPath -PathType Leaf)) {
	foreach ($line in [System.IO.File]::ReadAllLines((Resolve-Path -LiteralPath $DevVarsPath))) {
		if ($line -match '^\s*MCP_AUTH_TOKEN\s*=\s*(.*?)\s*$') {
			$token = $Matches[1]
			if ($token.Length -ge 2 -and (($token.StartsWith('"') -and $token.EndsWith('"')) -or ($token.StartsWith("'") -and $token.EndsWith("'")))) {
				$token = $token.Substring(1, $token.Length - 2)
			}
			break
		}
	}
}

if ([string]::IsNullOrWhiteSpace($token)) {
	throw "MCP_AUTH_TOKEN is missing. Set it in the process environment or in '$DevVarsPath'; never pass it as a command-line argument."
}

function Invoke-Mcp($bodyObj, $session) {
	$headers = @{
		Authorization          = "Bearer $token"
		Accept                 = "application/json, text/event-stream"
		"Mcp-Protocol-Version" = $proto
	}
	if ($session) { $headers["Mcp-Session-Id"] = $session }

	$response = Invoke-WebRequest `
		-UseBasicParsing `
		-Method Post `
		-Uri $Url `
		-Headers $headers `
		-ContentType "application/json" `
		-Body ($bodyObj | ConvertTo-Json -Depth 12 -Compress) `
		-TimeoutSec 60

	$sid = [string]$response.Headers["Mcp-Session-Id"]
	$resp = [string]$response.Content
	$dataLines = @()
	foreach ($line in ($resp -split "`n")) {
		if ($line -match '^data:\s?(.*)$') { $dataLines += $Matches[1] }
	}
	$payload = ($dataLines -join "")
	if (-not $payload) { $payload = $resp }
	return [pscustomobject]@{ Session = $sid; Payload = $payload }
}

# A valid sample profile. Edit freely — every value here satisfies the Aiden constraints.
$profile = @{
	profileType            = 0
	title                  = "MCP Test Brew"
	ratio                  = 16
	bloomEnabled           = $true
	bloomRatio             = 2
	bloomDuration          = 30
	bloomTemperature       = 96
	ssPulsesEnabled        = $true
	ssPulsesNumber         = 3
	ssPulsesInterval       = 20
	ssPulseTemperatures    = @(96, 95, 94)
	batchPulsesEnabled     = $true
	batchPulsesNumber      = 2
	batchPulsesInterval    = 30
	batchPulseTemperatures = @(96, 95)
}

$toolName = if ($ValidateOnly) { "validate_aiden_profile" } else { "create_aiden_brew_link" }

Write-Host "1/4 initialize ..." -ForegroundColor Cyan
$init = Invoke-Mcp @{ jsonrpc = "2.0"; id = 1; method = "initialize"; params = @{ protocolVersion = $proto; capabilities = @{}; clientInfo = @{ name = "test-tool"; version = "1.0.0" } } } $null
$sid = $init.Session
if (-not $sid) { Write-Host "No session id returned. Response:`n$($init.Payload)" -ForegroundColor Red; exit 1 }

Write-Host "2/4 notifications/initialized ..." -ForegroundColor Cyan
Invoke-Mcp @{ jsonrpc = "2.0"; method = "notifications/initialized" } $sid | Out-Null

Write-Host "3/4 tools/list ..." -ForegroundColor Cyan
$list = Invoke-Mcp @{ jsonrpc = "2.0"; id = 2; method = "tools/list"; params = @{} } $sid
$listedTools = ($list.Payload | ConvertFrom-Json).result.tools
$createTool = $listedTools | Where-Object { $_.name -eq "create_aiden_brew_link" }
$validateTool = $listedTools | Where-Object { $_.name -eq "validate_aiden_profile" }
if (-not $createTool -or -not $validateTool) {
	throw "Expected both Fellow Aiden tools in tools/list."
}
if ($createTool.annotations.readOnlyHint -ne $false) {
	throw "create_aiden_brew_link must be annotated as a write."
}
if ($validateTool.annotations.readOnlyHint -ne $true) {
	throw "validate_aiden_profile must be annotated as read-only."
}
Write-Host "Discovered: $($listedTools.name -join ', ')" -ForegroundColor Green

Write-Host "4/4 tools/call $toolName ..." -ForegroundColor Cyan
$res = Invoke-Mcp @{ jsonrpc = "2.0"; id = 3; method = "tools/call"; params = @{ name = $toolName; arguments = $profile } } $sid

$parsed = $res.Payload | ConvertFrom-Json
$text = $parsed.result.content[0].text
$isError = $parsed.result.isError
Write-Host "`n--- tool result ---" -ForegroundColor Yellow
if ($isError) {
	Write-Host $text -ForegroundColor Red
} else {
	Write-Host $text -ForegroundColor Green
}
