import clsx from 'clsx';
import { ConnectionState, stateLabel } from '@/stores/connectionStore';

const colour: Record<ConnectionState, string> = {
    idle: 'bg-transparent border border-subtle',
    connecting: 'bg-warning',
    connected: 'bg-success',
    disconnected: 'bg-subtle',
    error: 'bg-danger',
};

/** 7px connection-state dot. Connecting is the only state that animates. */
export function StatusDot({ state, className }: { state: ConnectionState; className?: string }) {
    return (
        <span
            role="img"
            aria-label={stateLabel[state]}
            title={stateLabel[state]}
            className={clsx('inline-block w-[7px] h-[7px] rounded-full shrink-0', colour[state], state === 'connecting' && 'animate-pulse', className)}
        />
    );
}
