# Security policy

## Supported versions

MethodGraph is in alpha. Only the latest commit on `main` receives security fixes. Once releases start, the newest release will also be supported.

## Reporting a vulnerability

**Please don't open a public issue for a security problem.** Report it privately through GitHub: go to the repository's **Security** tab and choose **Report a vulnerability**.

Include:

- what an attacker could do, and what they need (a crafted PDF, a malicious model endpoint, local access, …);
- steps to reproduce, with a minimal file if one is needed. Please don't attach real papers; a small PDF made for the report is best;
- the commit or version, your OS, and whether you ran `tauri dev` or a built app.

You should get an acknowledgement within 7 days. We'll keep you updated as we confirm and fix the problem, and credit you in the changelog unless you'd rather not be named. Please give us a reasonable time to ship a fix before you disclose the issue publicly; 90 days is the default.

## What MethodGraph treats as untrusted

These are the trust boundaries the code is designed around. Ways to cross them are exactly the reports we want.

- **PDF files.** A paper can be crafted. Parsing runs in a separate Python worker process. Nothing from a document may reach a shell command, `eval`, or a file path outside the project folder.
- **Paper text inside prompts.** Paper text is placed only inside a delimited passages slot, so a paper can try to instruct the model (prompt injection). Model output can only become graph content: it is validated against a JSON Schema, and every quote must be found in the paper. Model output is never executed. If prompt injection gets around either check, please report it.
- **Model endpoints.** Responses from any provider, local or remote, are treated as untrusted input and validated.
- **Project files.** A project folder may come from someone else. Its JSON files are parsed into strictly typed structures, and malformed files are rejected; every edit is checked against the graph's semantic rules before it is saved.

## Secrets and data leaving your machine

- API keys are read from an environment variable at request time. Settings store only the variable's *name*. A key written to settings, project files, logs, the response cache or crash output is a vulnerability.
- Paper text is sent only to the endpoint configured in Settings. Saving a non-local endpoint for the first time requires an explicit confirmation. Text sent anywhere else, or without that confirmation, is a vulnerability.
- The only other network access is the one-time download of Docling's models from Hugging Face on the first parse.

## Out of scope

- Wrong or incomplete extraction results, unless they bypass quote verification (an item marked *explicit* without a matching quote in the paper). Report extraction quality problems as normal issues.
- Problems that need an attacker who already controls your user account or your environment variables.
- Vulnerabilities in dependencies that MethodGraph's use of them doesn't make reachable. Report those upstream; do tell us if MethodGraph is affected.
