import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '../Text';
import { TextInput } from '../TextInput';
import type { PayoutRequestInput } from '../../types/susu';
import { money } from '../../utils/susu';

const NETWORKS = ['MTN', 'Telecel', 'AirtelTigo'];

interface Props {
  visible: boolean;
  amount: number;
  defaultName?: string;
  submitting: boolean;
  error?: string;
  onClose: () => void;
  onSubmit: (input: PayoutRequestInput) => void;
}

// Collects where the member wants their savings sent: mobile money or bank.
// The server validates again; this only catches obvious typos early.
export default function PayoutRequestModal({ visible, amount, defaultName, submitting, error, onClose, onSubmit }: Props) {
  const [method, setMethod] = useState<'momo' | 'bank'>('momo');
  const [network, setNetwork] = useState('MTN');
  const [momoNumber, setMomoNumber] = useState('');
  const [accountName, setAccountName] = useState(defaultName || '');
  const [bankName, setBankName] = useState('');
  const [bankAccount, setBankAccount] = useState('');
  const [bankBranch, setBankBranch] = useState('');
  const [localError, setLocalError] = useState('');

  const submit = () => {
    setLocalError('');
    if (accountName.trim().length < 3) return setLocalError('Enter the full name on the account.');
    if (method === 'momo') {
      const digits = momoNumber.replace(/\D/g, '');
      if (!(digits.length === 10 || (digits.length === 12 && digits.startsWith('233')))) {
        return setLocalError('Enter a valid mobile money number, e.g. 024 123 4567.');
      }
      onSubmit({ method, momo_network: network, momo_number: momoNumber, account_name: accountName.trim() });
    } else {
      if (bankName.trim().length < 2) return setLocalError("Enter your bank's name.");
      if (bankAccount.replace(/\D/g, '').length < 6) return setLocalError('Enter a valid account number.');
      onSubmit({
        method,
        bank_name: bankName.trim(),
        bank_account_number: bankAccount,
        bank_branch: bankBranch.trim(),
        account_name: accountName.trim(),
      });
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <View style={styles.headerRow}>
                <Text style={styles.title}>Request payout</Text>
                <TouchableOpacity onPress={onClose} hitSlop={10}><Ionicons name="close" size={22} color="#555" /></TouchableOpacity>
              </View>
              <Text style={styles.amount}>{money(amount)}</Text>
              <Text style={styles.sub}>
                Your group admin approves first, then MySokoApp reviews and sends the money to the account below.
              </Text>

              <View style={styles.toggle}>
                {(['momo', 'bank'] as const).map((m) => (
                  <TouchableOpacity key={m} style={[styles.toggleOpt, method === m && styles.toggleActive]} onPress={() => setMethod(m)}>
                    <Ionicons name={m === 'momo' ? 'phone-portrait-outline' : 'business-outline'} size={16} color={method === m ? '#FF8000' : '#9ca3af'} />
                    <Text style={[styles.toggleText, method === m && styles.toggleTextActive]}>{m === 'momo' ? 'Mobile money' : 'Bank account'}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {method === 'momo' ? (
                <>
                  <Text style={styles.label}>Network</Text>
                  <View style={styles.chips}>
                    {NETWORKS.map((n) => (
                      <TouchableOpacity key={n} style={[styles.chip, network === n && styles.chipActive]} onPress={() => setNetwork(n)}>
                        <Text style={[styles.chipText, network === n && styles.chipTextActive]}>{n}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <Text style={styles.label}>Mobile money number</Text>
                  <TextInput style={styles.input} value={momoNumber} onChangeText={setMomoNumber} keyboardType="phone-pad" placeholder="024 123 4567" placeholderTextColor="#9ca3af" />
                </>
              ) : (
                <>
                  <Text style={styles.label}>Bank name</Text>
                  <TextInput style={styles.input} value={bankName} onChangeText={setBankName} placeholder="e.g. GCB Bank" placeholderTextColor="#9ca3af" />
                  <Text style={styles.label}>Account number</Text>
                  <TextInput style={styles.input} value={bankAccount} onChangeText={setBankAccount} keyboardType="number-pad" placeholder="Account number" placeholderTextColor="#9ca3af" />
                  <Text style={styles.label}>Branch (optional)</Text>
                  <TextInput style={styles.input} value={bankBranch} onChangeText={setBankBranch} placeholder="e.g. Accra Central" placeholderTextColor="#9ca3af" />
                </>
              )}

              <Text style={styles.label}>Name on the account</Text>
              <TextInput style={styles.input} value={accountName} onChangeText={setAccountName} placeholder="Full name" placeholderTextColor="#9ca3af" />

              {!!(localError || error) && <Text style={styles.error}>{localError || error}</Text>}

              <TouchableOpacity style={[styles.submit, submitting && { opacity: 0.7 }]} onPress={submit} disabled={submitting}>
                {submitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.submitText}>Submit request</Text>}
              </TouchableOpacity>
              <Text style={styles.note}>Check the details carefully. MySokoApp pays exactly to this account.</Text>
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 20, paddingBottom: 32, maxHeight: '92%' },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 18, fontWeight: '700', color: '#111' },
  amount: { fontSize: 28, fontWeight: '800', color: '#16a34a', marginTop: 8 },
  sub: { fontSize: 13, color: '#555', marginTop: 4, lineHeight: 19 },
  toggle: { flexDirection: 'row', backgroundColor: '#f3f4f6', borderRadius: 12, padding: 4, marginTop: 16 },
  toggleOpt: { flex: 1, flexDirection: 'row', gap: 6, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  toggleActive: { backgroundColor: '#fff' },
  toggleText: { fontSize: 13, color: '#9ca3af', fontWeight: '600' },
  toggleTextActive: { color: '#FF8000' },
  label: { fontSize: 13, fontWeight: '600', color: '#374151', marginTop: 14, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, color: '#111' },
  chips: { flexDirection: 'row', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: '#e5e7eb' },
  chipActive: { backgroundColor: '#FF8000', borderColor: '#FF8000' },
  chipText: { fontSize: 13, color: '#555', fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  error: { color: '#dc2626', fontSize: 13, marginTop: 12 },
  submit: { backgroundColor: '#FF8000', borderRadius: 14, paddingVertical: 15, alignItems: 'center', marginTop: 20 },
  submitText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  note: { fontSize: 11.5, color: '#999', textAlign: 'center', marginTop: 10 },
});
