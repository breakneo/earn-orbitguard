import { ModalDialog } from "./ModalDialog";
import { PqInspector } from "./PqInspector";

interface PqLabModalProps {
  open: boolean;
  onClose: () => void;
  accountContractId: string;
  guardianContractId: string;
  currentNonce: string;
  onAnnounce: (message: string) => void;
}

export function PqLabModal({
  open,
  onClose,
  accountContractId,
  guardianContractId,
  currentNonce,
  onAnnounce,
}: PqLabModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Browser-Native ML-DSA-65 PQ Lab"
      subtitle="Zero-backend NIST FIPS 204 signing, verification, and 1-bit tamper verification matching Stellar Protocol 30 CAP-87."
      size="lg"
      testId="pq-lab-modal"
    >
      <PqInspector
        accountContractId={accountContractId}
        guardianContractId={guardianContractId}
        currentNonce={currentNonce}
        onAnnounce={onAnnounce}
      />
    </ModalDialog>
  );
}
