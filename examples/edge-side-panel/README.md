# Pop in the Edge side panel — private prototype

Load the `extension` folder via **edge://extensions → Developer mode → Load unpacked**. Pin the action. Configure the HTTPS URL of your Pop installation or chat, save, then choose **Abrir conversa neste painel**. The extension opens the actual PWA as an isolated frame on explicit request; verify the origin displayed above it. It never reads the page being browsed or stores login credentials. Browser framing restrictions, passkey policies and third-party session isolation may prevent chat or sign-in. If blocked, open the supplied top-level link and use Edge split screen. Do not weaken server headers or browser privacy controls.

CDP is independent: use the normal local Pop connection and Edge’s native inspection settings. This demo does not enable or pause debugging, identify the active tab, or assert machine connectivity.
