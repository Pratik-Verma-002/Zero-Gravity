import Link from "next/link";
import { Icon } from "@/components/Icon";

export default function NotFound() {
  return (
    <div className="grid place-items-center py-16">
      <div className="glass max-w-md rounded-[2rem] p-10 text-center">
        <p className="font-mono text-sm text-cyan-glow">404</p>
        <h1 className="mt-3 text-3xl font-semibold text-white">Lost in space</h1>
        <p className="mx-auto mt-3 text-slate-300">That page does not exist or has moved.</p>
        <Link href="/" className="btn btn-primary mt-8">
          <Icon name="home" size={16} />
          Back to home
        </Link>
      </div>
    </div>
  );
}
