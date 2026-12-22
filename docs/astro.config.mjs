// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Served at https://shellleap.com/docs/ from the same GitHub Pages site as the landing page
export default defineConfig({
	site: 'https://shellleap.com',
	base: '/docs',
	trailingSlash: 'ignore',
	// The SFTP guide repeated the SFTP page, so they are one page now
	redirects: { '/guides/sftp-file-transfer': '/docs/servers/sftp/' },
	integrations: [
		starlight({
			title: 'ShellLeap docs',
			description: 'How to install and use ShellLeap, a free, open-source SSH and SFTP client for Linux, Windows and macOS.',
			logo: { src: './src/assets/logo.svg', alt: 'ShellLeap' },
			favicon: '/favicon.svg',
			social: [{ icon: 'github', label: 'ShellLeap on GitHub', href: 'https://github.com/shareefsakk2/shellleap' }],
			editLink: { baseUrl: 'https://github.com/shareefsakk2/shellleap/edit/master/docs/' },
			customCss: ['./src/styles/theme.css'],
			// Cloudflare Web Analytics: cookieless page-view counts, same token as the landing page
			head: [{ tag: 'script', attrs: { defer: true, src: 'https://static.cloudflareinsights.com/beacon.min.js', 'data-cf-beacon': '{"token": "029eb5d0f78c45d09b483f2029e9169d"}' } }],
			components: { SocialIcons: './src/components/SocialIcons.astro' },
			sidebar: [
				{ label: 'Getting started', items: ['index', 'getting-started/install', 'getting-started/first-start'] },
				{
					label: 'Connecting',
					items: ['connecting/hosts-and-groups', 'connecting/jump-hosts', 'connecting/production-servers', 'connecting/import-ssh-config', 'connecting/keychain'],
				},
				{ label: 'Working on servers', items: ['servers/terminal', 'servers/sftp', 'servers/port-forwarding'] },
				{ label: 'Guides', items: ['guides/linux-ssh-client', 'guides/sftp-through-jump-host'] },
				{ label: 'AI (optional)', items: ['ai/turn-on-ai', 'ai/command-bar', 'ai/chat', 'ai/tasks'] },
				{ label: 'Agents', items: ['agents/connect', 'agents/claude-code', 'agents/access-levels', 'agents/activity-log', 'agents/keys'] },
				{ label: 'Compare', items: ['compare/similar-tools'] },
				{ label: 'Reference', items: ['reference/shortcuts', 'reference/settings', 'reference/troubleshooting'] },
			],
		}),
	],
});
