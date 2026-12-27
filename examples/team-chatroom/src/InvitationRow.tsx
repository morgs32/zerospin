import { useEffect, useState, type ReactNode } from 'react';

export function InvitationRow(props: {
  title: string;
  invitation: { role: string; expiresAt: number; status: string };
  children: ReactNode;
}) {
  const { title, invitation, children } = props;
  const { role, status, expiresAt } = invitation;
  const [expired, setExpired] = useState(() => expiresAt <= Date.now());
  useEffect(() => {
    if (status !== 'pending' || expired) return;
    const timer = window.setTimeout(
      () => setExpired(true),
      expiresAt - Date.now(),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt, expired, status]);

  return (
    <li className="invitation">
      <div>
        <strong>{title}</strong> · {role}
        <small>
          {status === 'pending'
            ? expired
              ? 'Expired'
              : 'Expires ' + new Date(expiresAt).toLocaleString()
            : status}
        </small>
      </div>
      {status === 'pending' && !expired && children}
    </li>
  );
}
