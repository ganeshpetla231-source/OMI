import { cn } from '../../utils/cn';

export function Card({ className, ...props }) {
  return <section className={cn('glass-panel rounded-2xl border p-5', className)} {...props} />;
}
