<?php web_start('Guide'); ?>
<h1 id="Guide">Guide</h1>
<p>Welcome to the REP Website Guide, <b class="<?= web_e(web_color($welcomeColor??null)) ?>"><?= web_e($me['username'] ?? 'Guest') ?></b>!</p>
<p>This should help you understand how to use this website along with Discord to manage your account on the server.</p><hr>
<h2 id="Verifying">Verifying</h2>
<p>On the home page you can verify/link your Discord and Minecraft accounts. Linking lets your nation membership be reflected on the Discord and Minecraft servers.</p>
<h3 id="Discord">Discord</h3>
<p>Enter your exact Discord username and generate a verification token. Copy the entire token (valid for 15 minutes), then use /verify with your website username and token in the Discord server. The bot will verify your Discord identity. Unlink an existing association before changing accounts.</p>
<h3 id="Minecraft">Minecraft</h3>
<p>Log onto the Minecraft server with the account to link. Enter your Minecraft username on the home page and click Send verify link. Open the private link from chat while signed into the same website account and confirm the link.</p>
<h2 id="Nation_Manager">Nation Manager</h2>
<p>The Nation Manager lets you join, create and leave a nation. Each nation has one leader, who can remove members, delete the nation, or transfer leadership to another member. A leader cannot leave without transferring leadership or deleting the nation.</p>
<p>Choose an immutable canonical identifier and optional display name and color. Open nations accept direct joins. Invite-only nations require requests, which the leader can accept or reject. One request per user is allowed; a new request replaces the old one. Opening a nation accepts eligible pending requests.</p>
<p>The leader is bolded and marked (Leader); your name and nation are italicized and marked with an asterisk. Select View nation / manage for actions. Guests can read rosters only. Website changes are saved before Minecraft or Discord synchronization; check global status rather than assuming the changes are already applied.</p>
<h2 id="Discord_Commands">Discord Commands</h2>
<p><code>/verify</code> links your Discord account.</p>
<p><code>/reset-password</code> privately issues a reset link for your linked website account.</p>
<p><code>/whitelist</code> allows authorized members to whitelist a Minecraft account, optionally adding the Whitelisted role to a selected Discord member.</p>
<p><code>/help</code> describes whitelist usage.</p>
<p><code>/status</code> reports Minecraft status.</p>
<h2 id="Recovery">Recovery and network access</h2>
<p>Use the linked Discord account or request Minecraft recovery while the linked player is online. Contact the owner if no usable linked account is available. A password reset does not grant network access. Login separately on the same network as your game client; native whitelisting is also required.</p>
<p><b>Development status:</b> Live Minecraft/Discord delivery, synchronization and network enforcement are not enabled yet. This is the Phase 5 local website.</p>
<h2 id="Coming_Later">Coming Later:</h2><p>State management and additional gameplay features are outside the initial release.</p>
<?php web_end(); ?>
