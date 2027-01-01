# AI Thing privacy and data flow

AI Thing stores conversation history, settings, and credentials on the machine running your environment. Project images and their versions live in your project. Anyone you grant access to an environment may be able to read its files or run commands with your permissions.

Your selected agent providers receive prompts and the context their tools send. Image generation sends prompts and input images to the selected provider. If you sign in to use hosted image credits, those requests pass through the AI Thing image service. Personal keys let you make requests directly. Review your providers’ privacy policies before sending sensitive information.

Remote connections use the servers and routes you configure. Optional integrations such as source control, updates, and model downloads contact their respective services. Product telemetry defaults to off. Sending usage events requires a configured endpoint and an enabled telemetry level. See [telemetry and diagnostics](docs/user/telemetry.md).

To disconnect a device, revoke its access in Settings. For questions, contact the [project maintainer](https://github.com/egefeyzioglu). Avoid posting private information in public issues.
