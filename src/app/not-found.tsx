import Link from 'next/link';

export default function NotFound() {
    return (
        <div className="flex flex-col items-center justify-center h-full gap-2 text-[14px]">
            <h2 className="text-[16px] font-semibold text-fg">Page not found</h2>
            <Link href="/" className="text-accent hover:underline">Back to sessions</Link>
        </div>
    );
}
