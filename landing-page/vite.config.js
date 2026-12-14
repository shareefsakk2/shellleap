import { resolve } from 'node:path'

export default {
    base: '/', // Served from the custom domain shellleap.com
    build: {
        outDir: 'dist',
        rollupOptions: {
            input: {
                main: resolve(import.meta.dirname, 'index.html'),
                termius: resolve(import.meta.dirname, 'termius-alternative/index.html'),
                putty: resolve(import.meta.dirname, 'putty-alternative/index.html'),
                mcp: resolve(import.meta.dirname, 'ssh-mcp-server/index.html'),
            }
        }
    }
}
