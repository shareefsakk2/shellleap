'use client';

import { ReactNode } from 'react';
import { Dialog } from './ui';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: ReactNode;
    footer?: ReactNode;
    width?: number;
}

/** Kept for existing callers; renders the shared Dialog. */
export function Modal({ isOpen, onClose, title, children, footer, width }: ModalProps) {
    return (
        <Dialog open={isOpen} onClose={onClose} title={title} footer={footer} width={width}>
            {children}
        </Dialog>
    );
}
