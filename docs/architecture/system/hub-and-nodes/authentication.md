# Authentication and credentials

[ADR-0694](../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub. A registered Node is now a local resident runtime that talks to no Hub. This page is history: Hub endpoints authenticated requests before allowing access, and each installed Node used a bearer token to reach the Hub.

Organization deployment policy, secret-free credential grants, and the owner-only credential source were removed by [ADR-0560](../../../decisions/foundation/0560-remove-unused-subsystems-to-harden-the-core.md).
