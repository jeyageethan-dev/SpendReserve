import { Bell, CreditCard, Plus, Send, Wallet } from 'lucide-react';
import { SpendingSummary, Transaction, AppTab } from '../types/finance';
import { formatCurrency } from '../lib/calculations';
import { resolveCategoryIcon } from '../lib/icons';
import './approved-dashboard-v5.css';

type Props = {
  summary: SpendingSummary;
  transactions: Transaction[];
  currency: string;
  onTab: (tab: AppTab) => void;
  onAdd: (type: 'cash_added' | 'cash_expense') => void;
  canAdd: boolean;
  showTelegramAlert: boolean;
};

export function ApprovedDashboardV5({
  summary, transactions, currency, onTab, onAdd, canAdd, showTelegramAlert,
}: Props) {
  const recent = transactions.slice(0, 5);
  return (
    <section id="sd5-react" className="sd5-react">
      <div className="sd5-content">
        <section className="sd5-wallet">
          <span>Cash Wallet</span>
          <strong>{formatCurrency(summary.currentCashBalance, currency)}</strong>
          {canAdd && <div>
            <button onClick={() => onAdd('cash_added')}><Plus /> Cash In</button>
            <button onClick={() => onAdd('cash_expense')}>↗ Spend</button>
          </div>}
          {showTelegramAlert && <footer><Send /> Telegram alert <span>Alerts on every save</span></footer>}
        </section>
        <section className="sd5-metrics">
          <article><Wallet /><small>CASH IN</small><b>{formatCurrency(summary.cashAdded, currency)}</b></article>
          <article><CreditCard /><small>CARD &amp; DIGITAL</small><b>{formatCurrency(summary.cardSpend, currency)}</b></article>
          <article><Bell /><small>TOTAL SPEND</small><b>{formatCurrency(summary.totalSpend, currency)}</b></article>
          <article><Wallet /><small>OUT OF WALLET</small><b>{formatCurrency(summary.outOfWallet, currency)}</b></article>
        </section>
        <section className="sd5-panel sd5-recent">
          <header><b>Recent activity</b><button onClick={() => onTab('transactions')}>View all →</button></header>
          {recent.map(tx => {
            const Icon = resolveCategoryIcon(tx.category);
            return (
              <button key={tx.id} onClick={() => onTab('transactions')}>
                <Icon />
                <span><b>{tx.notes || tx.category}</b><small>{tx.paymentMethod} · {new Date(`${tx.date}T00:00:00`).toLocaleDateString('en-GB')}</small></span>
                <strong className={tx.type === 'cash_added' ? 'in' : 'out'}>
                  {tx.type === 'cash_added' ? '+' : '−'} {formatCurrency(tx.amount, currency)}
                </strong>
              </button>
            );
          })}
        </section>
      </div>
    </section>
  );
}
