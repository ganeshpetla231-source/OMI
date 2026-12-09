import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PasswordField } from './PasswordField';

vi.mock('../../context/LanguageContext', () => ({
  useTranslation: () => ({ t: (key) => key }),
}));

describe('PasswordField', () => {
  it('places the show/hide button inside the input box and toggles visibility', () => {
    render(<PasswordField id="password" label="Password" value="secret12" onChange={() => {}} showStrength />);

    const input = screen.getByLabelText('Password');
    const toggle = screen.getByRole('button', { name: 'auth.showPassword' });
    const box = input.parentElement;

    expect(box).toHaveClass('input-with-trailing', 'relative');
    expect(box).toContainElement(toggle);
    expect(toggle.closest('.input-with-trailing__slot')).toHaveClass('absolute', 'inset-y-0', 'right-1');
    expect(input).toHaveClass('pr-12');
    expect(input).toHaveAttribute('type', 'password');
    expect(screen.getByText(/auth.passwordHint/).compareDocumentPosition(box) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    fireEvent.click(toggle);

    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'auth.hidePassword' })).toHaveAttribute('aria-pressed', 'true');
  });
});
