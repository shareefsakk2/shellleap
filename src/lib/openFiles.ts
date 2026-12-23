import { useSettingsStore } from '@/stores/settingsStore';

/**
 * What to say before SFTP tabs end (without `ids`: before ShellLeap quits) about files opened with
 * "Edit remote". Empty when there are none, or when "Confirm before closing" is off.
 */
export async function aboutOpenFiles(ids?: string[]): Promise<string> {
    if (!useSettingsStore.getState().settings.behavior.closeConfirmation) return '';
    try {
        return (await window.electron.invoke('sftp-open-files', { ids })) || '';
    } catch {
        return ''; // a question that can't be made must not keep a tab open
    }
}
