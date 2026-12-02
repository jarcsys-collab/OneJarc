#!/usr/bin/env bash
# Register a browser-only JARC web app (single-page app, e.g. Juno) in the JARC Microsoft tenant (Entra ID).
#
# Run as a JARC admin, easiest in Azure Cloud Shell (https://shell.azure.com, Bash):
# it already has the Azure CLI and is signed in. Elsewhere: install the Azure CLI,
# then `az login --allow-no-subscriptions` first.
#
#   APP_NAME=Juno REDIRECT_URIS="https://<juno address>/Views/Login/index.html https://<juno address>/blank.html" \
#     bash register-spa-app-entra.sh
#
# APP_NAME       the registration's name (also its role names, e.g. "Juno User").
# REDIRECT_URIS  space-separated sign-in return addresses: https only (http only for localhost). For Juno: its sign-in
#                page (Views/Login/index.html) and blank.html (sign-in inside OneJarc's frame).
#
# What it creates:
#   - App registration APP_NAME: JARC accounts only, single-page app sign-in, no secret
#   - API scope access_as_user (the token the app sends to n8n, which checks it), access token version 2
#   - App roles: user, admin
#   - Admin consent for the scope and basic sign-in (User.Read)
#   - "Assignment required" on, and you assigned as admin
# It stops without changing anything if an app with that name already exists.
# (Not for OneJarc on Railway: that uses its own web registration with a secret.)

set -euo pipefail

APP_NAME="${APP_NAME:-}"
REDIRECT_URIS="${REDIRECT_URIS:-}"
GRAPH="https://graph.microsoft.com/v1.0"
MS_GRAPH_APP_ID="00000003-0000-0000-c000-000000000000"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

new_id() { (uuidgen 2>/dev/null || cat /proc/sys/kernel/random/uuid) | tr 'A-Z' 'a-z'; }

# Microsoft can take a few seconds to make a new app visible everywhere, so retry.
graph() {
  local attempt
  for attempt in 1 2 3 4 5 6; do
    if az rest --only-show-errors "$@" 2>"$WORK/err"; then return 0; fi
    echo "  (waiting for Microsoft, attempt $attempt)" >&2
    sleep $((attempt * 5))
  done
  cat "$WORK/err" >&2
  return 1
}

if [ -z "$APP_NAME" ] || [ -z "$REDIRECT_URIS" ]; then
  echo "Set APP_NAME and REDIRECT_URIS first (see the top of this script)." >&2
  exit 1
fi
if ! [[ "$APP_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9\ ._-]{0,63}$ ]]; then
  echo "APP_NAME may only use letters, digits, spaces, dots, dashes and underscores." >&2
  exit 1
fi
URIS_JSON=""
for uri in $REDIRECT_URIS; do
  if ! [[ "$uri" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$ || "$uri" =~ ^http://localhost(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$ ]]; then
    echo "Not a valid sign-in address: $uri (https only; http only for localhost; no query or #)." >&2
    exit 1
  fi
  URIS_JSON="${URIS_JSON:+$URIS_JSON, }\"$uri\""
done

echo "Checking sign-in..."
TENANT_ID="$(az account show --query tenantId -o tsv)"
ME_ID="$(az ad signed-in-user show --query id -o tsv)"
ME_NAME="$(az ad signed-in-user show --query userPrincipalName -o tsv)"
echo "  Tenant: $TENANT_ID"
echo "  You:    $ME_NAME"

if [ -n "$(az ad app list --display-name "$APP_NAME" --query '[].appId' -o tsv)" ]; then
  echo "An app named $APP_NAME already exists in this tenant. Nothing was changed." >&2
  echo "Check it in Entra admin centre > App registrations, or delete it first." >&2
  exit 1
fi

SCOPE_ID="$(new_id)"
USER_ROLE_ID="$(new_id)"
ADMIN_ROLE_ID="$(new_id)"

cat > "$WORK/app.json" <<JSON
{
  "displayName": "$APP_NAME",
  "signInAudience": "AzureADMyOrg",
  "spa": { "redirectUris": [$URIS_JSON] },
  "api": {
    "requestedAccessTokenVersion": 2,
    "oauth2PermissionScopes": [{
      "id": "$SCOPE_ID",
      "value": "access_as_user",
      "type": "User",
      "isEnabled": true,
      "adminConsentDisplayName": "Access $APP_NAME as the signed-in user",
      "adminConsentDescription": "Lets $APP_NAME call its services as the signed-in JARC user.",
      "userConsentDisplayName": "Access $APP_NAME as you",
      "userConsentDescription": "Lets $APP_NAME call its services as you."
    }]
  },
  "appRoles": [
    {
      "id": "$USER_ROLE_ID",
      "allowedMemberTypes": ["User"],
      "value": "user",
      "displayName": "$APP_NAME User",
      "description": "Can sign in to $APP_NAME and use it.",
      "isEnabled": true
    },
    {
      "id": "$ADMIN_ROLE_ID",
      "allowedMemberTypes": ["User"],
      "value": "admin",
      "displayName": "$APP_NAME Admin",
      "description": "Administers $APP_NAME.",
      "isEnabled": true
    }
  ]
}
JSON

echo "1/6 Creating the $APP_NAME app registration..."
# Not retried: a repeat could create a second app.
read -r CLIENT_ID APP_OBJECT_ID < <(az rest --only-show-errors --method POST --uri "$GRAPH/applications" \
  --body "@$WORK/app.json" --query '[appId, id]' -o tsv)
if [ -z "${CLIENT_ID:-}" ] || [ -z "${APP_OBJECT_ID:-}" ]; then
  echo "Creating the app registration failed. Nothing else was changed." >&2
  exit 1
fi
echo "  Client ID: $CLIENT_ID"

cat > "$WORK/app-patch.json" <<JSON
{
  "identifierUris": ["api://$CLIENT_ID"],
  "requiredResourceAccess": [
    { "resourceAppId": "$CLIENT_ID", "resourceAccess": [{ "id": "$SCOPE_ID", "type": "Scope" }] },
    { "resourceAppId": "$MS_GRAPH_APP_ID", "resourceAccess": [{ "id": "e1fe6dd8-ba31-4d61-89e7-88639da4683d", "type": "Scope" }] }
  ]
}
JSON

echo "2/6 Setting the API address and permissions..."
graph --method PATCH --uri "$GRAPH/applications/$APP_OBJECT_ID" --body "@$WORK/app-patch.json" > /dev/null

echo "3/6 Creating the enterprise application..."
cat > "$WORK/sp.json" <<JSON
{ "appId": "$CLIENT_ID", "appRoleAssignmentRequired": true }
JSON
SP_ID="$(graph --method POST --uri "$GRAPH/servicePrincipals" --body "@$WORK/sp.json" --query id -o tsv)"
GRAPH_SP_ID="$(graph --method GET --uri "$GRAPH/servicePrincipals(appId='$MS_GRAPH_APP_ID')" --query id -o tsv)"

echo "4/6 Granting admin consent..."
cat > "$WORK/grant-api.json" <<JSON
{ "clientId": "$SP_ID", "consentType": "AllPrincipals", "resourceId": "$SP_ID", "scope": "access_as_user" }
JSON
cat > "$WORK/grant-graph.json" <<JSON
{ "clientId": "$SP_ID", "consentType": "AllPrincipals", "resourceId": "$GRAPH_SP_ID", "scope": "openid profile offline_access User.Read" }
JSON
graph --method POST --uri "$GRAPH/oauth2PermissionGrants" --body "@$WORK/grant-api.json" > /dev/null
graph --method POST --uri "$GRAPH/oauth2PermissionGrants" --body "@$WORK/grant-graph.json" > /dev/null

echo "5/6 Making you a $APP_NAME Admin..."
cat > "$WORK/assign.json" <<JSON
{ "principalId": "$ME_ID", "resourceId": "$SP_ID", "appRoleId": "$ADMIN_ROLE_ID" }
JSON
graph --method POST --uri "$GRAPH/servicePrincipals/$SP_ID/appRoleAssignedTo" --body "@$WORK/assign.json" > /dev/null

echo "6/6 Done."
cat <<SUMMARY

$APP_NAME is registered. Send these two IDs (public, not secrets):

  Application (client) ID: $CLIENT_ID
  Directory (tenant) ID:   $TENANT_ID

Sign-in addresses registered: $REDIRECT_URIS
API scope: api://$CLIENT_ID/access_as_user

To let other people in: Entra admin centre > Enterprise applications > $APP_NAME >
Users and groups > Add user/group, and pick the $APP_NAME User or $APP_NAME Admin role.
SUMMARY
