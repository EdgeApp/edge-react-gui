export type LocaleStringKey = keyof typeof strings

const strings = {
  // #region Action Queue Display Info
  // Unknown
  action_queue_display_unknown_title: `Unknown action`,
  action_queue_display_unknown_message: `Edge is unable to identify the type of action being completed.`,
  // close
  aciton_queue_display_close_title: 'Closing Loan',
  action_queue_display_close_message: `Edge is paying principal in full and withdrawing the remaining collateral.`,
  // seq
  action_queue_display_seq_title: `Action steps`,
  action_queue_display_seq_message: `Doing a sequence of actions.`,
  // par
  action_queue_display_par_title: `Action group`,
  action_queue_display_par_message: `Doing multiple actions at once.`,
  // fiat_buy
  action_queue_display_fiat_buy_title: `Purchase %s`,
  action_queue_display_fiat_buy_message: `Purchase %1$s from %3$s.`,
  // fiat_sell
  action_queue_display_fiat_sell_title: `Deposit funds to bank`,
  action_queue_display_fiat_sell_message: `Your %1$s is being sold by our partners and deposited into your bank account through %2$s.`,
  // loan_borrow
  action_queue_display_loan_borrow_title: `Take out loan`,
  action_queue_display_loan_borrow_message_1s: `A %1$s loan has been requested and is on its way to your wallet.`,
  // loan_deposit
  action_queue_display_loan_deposit_title: `Depositing %1$s as collateral`,
  action_queue_display_loan_deposit_message: `Edge has sent your %1$s tokens to %2$s and is awaiting confirmation of the transfer.`,
  // loan_repay
  action_queue_display_loan_repay_title: `Repay loan principal`,
  action_queue_display_loan_repay_message: `Make a payment towards your loan principal.`,
  // loan_repay_with_collateral
  action_queue_display_loan_repay_with_collateral_title: `Repay loan principal with collateral`,
  action_queue_display_loan_repay_with_collateral_message: `Make a payment towards your loan principal using your collateral on AAVE.`,
  // loan_withdraw
  action_queue_display_loan_withdraw_title: `Withdraw collateral from loan`,
  action_queue_display_loan_withdraw_message: `Withdraw %1$s from loan.`,
  // swap
  action_queue_display_swap_title: `Swap %1$s into %2$s`,
  action_queue_display_swap_message: `To use %1$s as collateral, %2$s must swap %1$s into %3$s to put it on the same network as %4$s (%5$s).`,

  // Action Queue Push Notifications
  action_queue_push_notification_title: `Action Complete`,
  action_queue_push_notification_body: `Edge has completed processing your loan operation.`,

  // #endregion

  // #region ActionDisplay v2:

  // Action Step Display Strings
  action_display_title_create: 'Creating Loan',
  action_display_title_swap: 'Swapping Funds',

  action_display_message_create_3s:
    '%1$s is creating your loan on %2$s using your %3$s as collateral',
  action_display_message_swap_4s:
    '%1$s is swapping your %2$s into %3$s for deposit into %4$s. This may take a few mins to several hours…',
  action_display_message_swap_fees_5s:
    '%1$s is swapping your %2$s into %3$s and %4$s (to pay fees) for deposit into %5$s. This may take a few mins to several hours…',

  // Complete Display Strings
  action_display_title_complete_default: 'Congratulations!',
  action_display_message_complete_default:
    'Your transactions completed successfully!\nPlease allow time for your accounts to update.',
  action_display_message_complete_wallet_2s:
    'Your loan is complete! \nYou should see %1$s in your %2$s account',
  action_display_message_complete_bank:
    'Your loan is complete! \nYou should see funds in your bank account in 1-4 days',

  // #endregion

  bitpay_metadata_name: 'Invoice ID: %s',
  bitcoin_received: '%1$s Received',

  // Shown instead of the app when the core fails to start at all:
  boot_failed_message_1s: 'Edge failed to start: %1$s',

  dialog_title: 'Set Auto Logoff time',
  share_subject: 'Hey, I think you should try %s',
  share_message:
    'You can buy, store, and trade dozens of cryptocurrencies all in one app.',

  drawer_borrow_dollars: 'Borrow Dollars',
  drawer_exchange_rate_loading: 'Exchange Rate Loading',
  drawer_exchange: 'Exchange',
  drawer_scan_qr_send: 'Scan QR',
  drawer_sweep_private_key: 'Sweep Private Key',
  drawer_fio_names: 'FIO Names',
  drawer_fio_requests: 'FIO Requests',
  drawer_gift_cards: 'Gift Cards',

  network_alert_title: 'No Internet connection',
  fio_network_alert_text: 'FIO functionality requires internet connection.',
  fio_address_choose_label: 'Choose a FIO Crypto Handle',
  fio_domain_choose_label: 'Choose a FIO Domain',
  fio_address_choose_domain_label: 'Choose FIO Domain for Your Crypto Handle',

  scan_qr_label: 'Scan QR Code',

  // Error messages:

  error_no_email_account:
    'No email account setup on phone. Please setup an email account on your phone to use this feature.',
  invalid_email: 'Please enter a valid email address.',
  error_paymentprotocol_empty_output_invoice:
    'Received no output in payment request',
  error_paymentprotocol_empty_verification_hex_req:
    'Generated empty transaction hex(es)',
  error_paymentprotocol_currency_not_supported:
    'Payment Protocol invoice payments in %s not currently supported. Please choose another payment currency.',
  error_paymentprotocol_invalid_payment_option:
    'Payment Protocol invoice does not accept this currency. Accepted currencies: %s',
  error_paymentprotocol_fetch: 'Payment Protocol %s fetch error (%s)%s',
  error_paymentprotocol_multi_output_invoice:
    'Multiple outputs found in payment request',
  error_paymentprotocol_multi_tx_invoice:
    'Multiple transactions found in payment request',
  error_paymentprotocol_no_payment_option:
    'No currencies available for this Payment Protocol invoice. Accepted currencies: %s',
  error_paymentprotocol_tx_verification_failed:
    'Payment Protocol transaction verification mismatch',
  error_spend_amount_less_then_min_s: 'Spend amount is less than minimum of %s',
  error_amount_too_low_to_stake_s:
    'The amount %s is too low to stake successfully',
  error_balance_below_minimum_to_stake_2s:
    'Your balance of %1$s does not meet the minimum %2$s required to stake.',
  error_inactive_validator:
    'The selected validator is inactive. Please select a different validator or try again later.',
  error_no_market_data: 'Could not load market data for this asset.',
  error_data_unavailable: 'Data unavailable.',

  // Warning messages:
  warning_low_fee_selected: 'Low Fee Selected',
  warning_custom_fee_selected: 'Custom Fee Selected',
  warning_low_or_custom_fee:
    'Using a low fee may increase the amount of time it takes for your transaction to confirm. In rare instances your transaction can fail.',
  warning_alphanumeric: 'Only letters and numbers can be used',
  warning_please_wait_title: 'Please Wait',

  warning_scam_title: 'Scam Warning',
  warning_scam_message_financial_advice_s: '%s will not give financial advice.',
  warning_scam_message_irreversibility:
    'Cryptocurrency transactions are irreversible.',
  warning_scam_message_unknown_recipients:
    'Do not send money to people or organizations you do not know.',
  warning_scam_footer_s:
    'If you have any questions or concerns regarding this send, please contact %s',

  warning_scam_message: 'Has anyone helped you set up this account?',
  warning_scam_message_no_1s:
    'Great, if you ever have any questions, please reach out to our support team at %1$s.',
  warning_scam_message_yes_1s: `Please proceed with caution! Assistance with account creation has the potential for fraud. Users should never share passwords or private keys. Social media and chat platforms have been involved in attacks. Do not send cryptocurrency to strangers. If you believe you're being taken advantage of, please contact our support team at %1$s.`,

  warning_token_exists_1s:
    'The entered token already exists as a built-in token %1$s',
  warning_battery_saver: `Battery Saver Detected! Balances may not update. For the best experience, please turn off battery saver mode.`,

  warning_sending_pix_to_email_title: 'Sending PIX payment to email address',
  warning_sending_pix_to_email_body:
    'You scanned or entered an email address which is a valid Brazil PIX payment address. Continuing will create a PIX payment of Tron USDT to the email address provided.',
  warning_sending_to_fio_address_title: 'Sending to a FIO Address',
  warning_sending_to_fio_address_resolves_3s:
    '%1$s is a FIO address. Your %2$s will go to the address its owner registered:\n\n%3$s',
  warning_sending_to_fio_address_not_name_1s:
    "It will not go to %1$s. A FIO address does not route, bridge, swap, or convert funds to another network. Anyone can register one, including names that contain someone else's address.",
  warning_sending_to_fio_address_no_routing:
    "A FIO address does not route, bridge, swap, or convert funds to another network. Anyone can register one, including names that contain someone else's address.",
  warning_sending_to_fio_address_owner:
    'Only continue if you know who owns this FIO address. Otherwise, treat this as a scam. Sent funds cannot be recovered.',
  warning_earn:
    'Staking cryptocurrency carries risks including loss of funds, smart contract failures, volatility-induced losses, and asset lock periods. Please research each Earn option thoroughly.',

  // Alert component:
  alert_dropdown_alert: 'Alert! ',
  alert_dropdown_warning: 'Warning! ',

  azteco_success: `You've redeemed an Azteco bitcoin card. Funds should arrive shortly.`,
  azteco_invalid_code: 'Invalid Azteco code.',
  azteco_service_unavailable:
    'Error contacting Azteco server. Please try again later.',

  // Request for Address Protocol
  reqaddr_error_unsupported_chains:
    '%1$s does not support the following chains listed in the request: %2$s',
  reqaddr_error_invalid_redir: `Invalid 'redir' query in request for payment address`,
  reqaddr_error_no_currencies_found:
    'No currencies found in request for payment address',
  reqaddr_error_no_wallets_selected:
    'No wallets selected for request for payment address',
  reqaddr_error_post_redir:
    'Post and redir address not found in request for payment address',
  reqaddr_application_fragment: 'An application',
  reqaddr_confirm_modal_title: 'Confirm request?',
  reqaddr_confirm_modal_message:
    '%1$s is requesting a payment address for %2$s. Choose wallets for request?',

  max_spend_unavailable_modal_title: 'Max Spend Unavailable',
  max_spend_unavailable_modal_message:
    'Unable to calculate maximum spendable amount for currency %s. Please enter amount.',
  exchange_failed: 'Exchange Failed',
  exchange_congratulations: 'Congratulations!',
  exchange_congratulations_success: 'Your exchange is being processed!',
  exchange_congratulations_note:
    'Processing may take up to 24 hours to complete.',
  no_exchange_amount: 'No Amount Selected',
  select_exchange_amount: 'Please enter an amount to exchange',
  select_exchange_amount_short: 'Enter an Amount',
  fragment_wallets_addwallet_fiat_hint: 'Choose a fiat currency',
  managetokens_detected_tokens_header: 'Auto Detected Tokens',
  managetokens_all_tokens_header: 'All Tokens',
  managetokens_top_instructions: 'Select tokens to display in wallet:',
  addtoken_contract_address_input_text: 'Contract Address',
  addtoken_currency_code_input_text: 'Token Code',
  addtoken_invalid_information:
    'Please enter valid token information and try again',
  addtoken_invalid_1s: 'Please enter valid %1$s and try again',
  addtoken_denomination_input_text: 'Number of Decimal Places',
  addtoken_name_input_text: 'Token Name',
  addtoken_add: 'Add Custom',
  edittoken_delete_token: 'Delete Token',
  edittoken_delete_prompt: 'Are you sure you want to delete this token?',
  edittoken_invalid_decimal_places:
    'Please enter a valid number of decimal places.',
  fragment_create_wallet_create_wallet: 'Create Wallet',
  fragment_create_wallet_edit_settings_instructions:
    'Tap on wallet to edit settings',
  fragment_create_wallet_instructions: 'Tap on wallet to edit name',
  fragment_create_wallet_select_valid: 'Please select valid data',
  fragment_request_copy_title: 'Copy',
  fragment_request_subtitle: 'Receive',
  fragment_request_address_uri_copied:
    'Request address URI copied to clipboard',
  fragment_copied: 'Successfully copied to clipboard',
  fragment_aggregate_id: 'Aggregate ID',
  fragment_copy_aggregate_id: 'Copy Aggregate ID',
  fragment_copy_event_id: 'Copy Event ID',
  fragment_event_id: 'Event ID',
  fragment_error_report_id_copied: 'Error report ID copied',
  request_minimum_notification_title: 'Minimum Balance Required',
  request_xrp_minimum_notification_body_1xrp:
    'A minimum balance of 1 XRP is required for an address on the XRP Ledger to be active. The 1 XRP is an unspendable reserve on the network. The reserve is met as soon as the address balance reaches 1 XRP or more. Any amount above this reserve is available for transactions.',
  request_xrp_minimum_notification_alert_body_1xrp:
    'This wallet will always require a 1 XRP minimum',
  request_xlm_minimum_notification_body:
    'Stellar (XLM) wallets require a 1 XLM minimum balance. You must deposit at least 1 XLM to this address before this wallet will show a balance or transactions. 1 XLM will be unspendable for the lifetime of this wallet address.',
  request_xlm_minimum_notification_alert_body:
    'This wallet will always require a 1 XLM minimum',
  request_dot_minimum_notification_body_1:
    'Polkadot (DOT) wallets require a 0.01 DOT minimum balance. You must deposit at least 0.01 DOT to this address before this wallet will be activated.',
  request_dot_minimum_notification_alert_body_1:
    'This wallet will always require a 0.01 DOT minimum',
  request_lld_minimum_notification_body:
    'Liberland (LLD) wallets require a 1 LLD minimum balance. You must deposit at least 1 LLD to this address before this wallet will show a balance or transactions. 1 LLD will be unspendable for the lifetime of this wallet address.',
  request_lld_minimum_notification_alert_body:
    'This wallet will always require a 1 LLD minimum',
  fragment_send_address: 'Address',
  fragment_send_flash: 'Flash',
  fragment_send_album: 'Album',
  fragment_required: 'Required',
  scan_invalid_address_error_title: 'Invalid Address',
  scan_invalid_address_error_description: 'Not a valid public address',
  send_to_self_error_message: 'You cannot send to the same wallet',
  send_address_invalid_1s: 'This is not a valid %1$s address.',
  send_address_other_network_1s:
    'This address is on another network. This send can only go to an address on %1$s.',
  send_address_unrecognized_1s:
    'This address does not match any network %1$s can send to from this wallet.',
  send_recipient_network_changed_1s: 'Recipient network changed to %1$s.',
  send_check_recipient_network_1s:
    'Make sure the recipient is on the %1$s network.',
  send_address_no_network_selected:
    'No network was selected, so the address was not added.',
  fragment_send_subtitle: 'Send',
  fragment_send_myself: 'Myself',
  fragment_send_from_label: 'From',
  fragment_stake_label: 'Stake',
  fragment_transaction_exchange: 'Exchange',
  fragment_transaction_expense: 'Expense',
  fragment_transaction_income: 'Income',
  transaction_received_1s: 'Received %1$s',
  transaction_sent_1s: 'Sent %1$s',
  fragment_transaction_transfer: 'Transfer',
  fragment_wallet_unconfirmed: 'Pending',
  fragment_transaction_list_tx_dropped: 'Dropped',
  fragment_transaction_list_tx_failed: 'Failed',
  fragment_transaction_list_tx_synchronizing: 'Syncing...',
  fragment_transaction_list_confirmation_progress: '%s of %s Confirmations',
  fragment_transaction_list_unconfirmed_rbf2:
    'Awaiting confirmation; may be cancelled',
  fragment_transaction_list_transaction: 'Transactions',
  transaction_list_buy_crypto_message: 'Buy %s',
  transaction_list_loading_txs: 'Loading Transactions…',
  transaction_list_no_tx_yet: 'No transactions yet',
  transaction_list_no_tx_support_yet:
    'Transaction history is not yet supported',
  transaction_list_search: 'Search Transactions',
  transaction_list_search_no_result: 'Search returned no results',
  transaction_list_recent_transactions: 'Recent Transactions',
  fragment_wallets_balance_text: 'Total Balance',
  fragment_wallets_unhide_balance_text: 'Unhide Balance',
  fragment_wallets_balance_hidden_toast:
    'Balances are hidden. Tap “Unhide Balance” to show them again.',
  fragment_wallets_delete_wallet: 'Archive Wallet',
  fragment_wallets_delete_token: 'Disable Token',
  fragment_wallets_delete_token_prompt_2s:
    'Are you sure you want to disable token %1$s in your %2$s wallet?',
  fragment_wallets_resync_wallet: 'Resync Wallet',
  fragment_wallets_split_wallet: 'Split Wallet',
  fragment_wallets_copy_seed: 'Copy Seed',
  fragment_wallets_copied_seed_clears:
    'Copied seed. The clipboard will clear in 1 minute.',
  fragment_wallets_get_seed_wallet: 'Get Seed',
  fragment_wallets_pause_wallet: 'Pause Wallet',
  fragment_wallets_unpause_wallet: 'Unpause Wallet',
  fragment_wallets_wallet_paused: 'Wallet Paused',
  fragment_wallets_wallet_disabled: 'Wallet Disabled',
  fragment_wallets_wallet_engine_failed_1s: 'Engine Failed: %1$s',
  fragment_wallets_view_private_view_key: 'Private View Key',
  fragment_wallets_view_private_view_key_warning_s: `The private view key allows the receiver to see the balance in your %1$s wallet. Do not share this key unless necessary, such as for tax purposes, accounting, or similar reasons.`,
  fragment_wallets_view_in_explorer: 'View in Explorer',
  wallet_menu_explorer_no_address_error:
    'Unable to load a wallet address to view.',
  wallet_menu_explorer_no_account_title: 'No Account Yet',
  wallet_menu_explorer_no_account_message:
    'This wallet does not have an account on the network yet, so the explorer has nothing to show. Try again after the wallet receives its first deposit.',
  fragment_wallets_view_xpub: 'View XPub Address',
  fragment_wallets_sign_message: 'Sign Message',
  sign_message_title: 'Sign Message',
  sign_message_instructions:
    'Some exchanges ask you to prove you control this wallet by signing a message they provide. Paste the exact message below and sign it with your wallet address, then copy the signature back to the exchange.',
  sign_message_address_input_placeholder: 'Enter or paste the wallet address',
  sign_message_address_helper:
    'Defaults to your current receive address. To match a specific address you already gave the exchange, enter it here. This wallet must control the address.',
  sign_message_use_default_address: 'Use default address',
  sign_message_input_placeholder: 'Paste the message from the exchange',
  sign_message_format_label: 'Signature Format',
  sign_message_format_standard: 'Standard (Electrum)',
  sign_message_format_bip137: 'BIP-137',
  sign_message_format_helper:
    'Most verifiers accept Standard (Electrum). Choose BIP-137 if an exchange requires the strict SegWit signature format.',
  sign_message_sign_button: 'Sign Message',
  sign_message_signature_label: 'Signature',
  sign_message_safety_note:
    'Only sign messages from a service you trust. A signature proves you control this address but never reveals your private keys.',
  sign_message_no_address_error:
    'Unable to load a wallet address to sign with.',
  sign_message_address_not_owned_error:
    'This wallet does not control that address. Enter an address that belongs to this wallet.',
  fragment_wallets_pubkey_copied_title: 'XPub Address Copied',
  fragment_wallets_export_transactions: 'Export Transactions',
  fragment_wallets_rename_wallet: 'Rename Wallet',
  fragment_wallets_resync_wallet_first_confirm_message_mobile:
    'Are you sure you want to resync \n',
  fragment_wallets_get_seed_title: 'Reveal Master Private Key',
  fragment_wallets_get_seed_warning_message:
    'Sharing your master private key may put you at risk of fraudulent tokens and loss of funds.\n\nDo not share your key with anyone.\n\nBy entering your password, you are confirming that you understand the risks.',
  fragment_wallets_get_raw_keys_title: 'Reveal Raw Keys',
  fragment_wallets_get_raw_keys_warning_message:
    'Sharing your raw keys may put you at risk of fraudulent tokens and loss of funds.\n\nDo not share your keys with anyone.\n\nBy entering your password, you are confirming that you understand the risks.',
  fragmet_wallets_delete_wallet_first_confirm_message_mobile:
    'Are you sure you want to archive ',
  fragmet_wallets_delete_fio_extra_message_mobile:
    'Archiving this FIO wallet will remove access to any FIO addresses you have linked to this wallet.',
  fragmet_wallets_delete_eth_extra_message:
    'Archiving this wallet will also archive any enabled tokens for this wallet.',
  wallet_list_add_wallet: 'Add Wallet',
  wallet_list_add_token: 'Add Token',
  wallet_list_referral_link_currency_invalid: 'Currency to create is invalid',
  wallet_list_referral_link_currency_loading:
    'Hang tight. Creating wallet necessary for this promotion',
  wallet_list_referral_link_ask_wallet_creation_1s:
    'You need a %1$s wallet for this promotion. Would you like to create one?',
  wallet_list_wallet_search: 'Search Wallets',
  compromised_key_label: 'Compromised Key',
  create_new_account: 'Create New Account',
  create_wallet_choice_new_button: 'Create New Wallet',
  create_wallet_choice_new_button_fragment: 'New Wallet',
  create_wallet_select_wallet_for_assets:
    'Please select the wallet you would like to add the following assets: %s',
  create_wallet_import_title: 'Import Wallet',
  create_wallet_import_options_title: 'Import Options',
  create_wallet_import_options_birthday_height: 'Wallet Birthday Height',
  create_wallet_import_options_birthday_height_description:
    'The birthday height is the network block height that your wallet will start synchronizing from.',
  create_wallet_import_options_passphrase: 'Seed passphrase',
  create_wallet_import_options_passphrase_description:
    'A passphrase is an optional extra word or phrase you add to your recovery seed.',
  create_wallet_imported_backend_title: 'Choose A Different Server',
  create_wallet_imported_backend_message:
    "Edge LWS isn't supported for imported wallets. You can use a full node or a custom LWS server.",
  create_wallet_imported_backend_use_full_node: 'Use Full Node',
  create_wallet_imported_backend_more_settings: 'More Settings',
  create_wallet_imports_title: 'Import Wallets',
  create_wallet_import_all_instructions:
    'Enter your private seed, private key, or active key to verify and restore the associated wallet',
  create_wallet_import_instructions:
    'Enter your private seed to verify and restore the associated wallet',
  create_wallet_import_input_prompt: 'Private Seed',
  create_wallet_import_key_instructions:
    'Enter your private key to verify and restore the associated wallet',
  create_wallet_import_input_key_prompt: 'Private Key',
  create_wallet_import_input_key_or_seed_instructions:
    'Enter your private seed or private key to verify and restore the associated wallet',
  create_wallet_import_input_key_or_seed_prompt: 'Private Key or Private Seed',
  create_wallet_import_polkadot_input_key_or_seed_instructions:
    'Enter your private seed or private key to verify and restore the associated ed25519 wallet',
  create_wallet_import_active_key_input_prompt: 'Active Private Key',
  create_wallet_import_active_key_instructions:
    'Enter your active private key to verify and restore the associated wallet:',
  create_wallet_edit: 'Edit',
  create_wallet_tokens: 'Tokens',
  create_wallet_select_valid_crypto: 'Please select a valid wallet type',
  create_wallet_invalid_input: 'Invalid input',
  create_wallet_name_label: 'Wallet Name:',
  create_wallet_crypto_type_label: 'Wallet Type:',
  create_wallet_fiat_type_label: 'Wallet Fiat:',
  create_wallet_failed_import_header: 'Import Key Failed',
  create_wallet_all_failed: 'Please edit the key and try again.',
  create_wallet_some_failed: `The following assets cannot be imported with the provided seed: %s. Would you like to continue importing all other assets?`,
  create_wallet_all_disabled_import: `No selected assets can be imported. You can create new wallets or go back and select different assets.`,
  create_wallet_some_disabled_import: `The following assets cannot be imported: %s. \nWould you like to continue importing all other assets?`,
  create_wallet_no_assets_selected: 'No assets selected',
  create_wallet_failed_message:
    'Wallet creation failed due to timeout. Please check your internet connection and try again later.',
  create_wallet_create_account: 'Create Account',
  create_wallet_account_activate: 'Activate Account',
  create_wallet_account_handle: 'Account Handle',
  create_wallet_account_select_instructions_with_cost_4s:
    'All new %1$s wallets require a one time payment to activate the account and name. This payment is required by the %2$s network and not a requirement of %3$s.\n\nThe current cost is equivalent to %4$s but may fluctuate in the future.\n\nPlease select a wallet to pay from:',
  create_wallet_account_make_payment_2s:
    'You are about to make the following payment to activate your %1$s account for your %2$s wallet:',
  create_wallet_account_select_wallet: 'Select Wallet',
  create_wallet_account_review_instructions:
    'Create a unique account handle, this will also be the name of your %s wallet:',
  create_wallet_account_requirements_eos:
    '• Must be exactly 12 characters\n• Must include only lowercase letters a-z or numbers 1-5\n',
  create_wallet_account_invalid_account_name:
    'Invalid account name. Does not fit requirements',
  create_wallet_account_account_name_unavailable:
    'Account name unavailable. Please choose another',
  create_wallet_account_unknown_error:
    'Unknown error checking account name. Please try again later',
  create_wallet_account_confirm:
    'Double-check your wallet and payment info before submitting.',
  create_wallet_account_amount_due: 'Amount due:',
  create_wallet_account_error_sending_transaction: 'Error sending transaction',
  create_wallet_account_payment_sent_title: 'Payment Sent',
  create_wallet_account_payment_sent_message:
    'Activation payment sent. Please wait for a confirmation on your transaction before using your new wallet.',
  create_wallet_account_handle_unavailable_modal_title:
    'Account Handle Unavailable',
  create_wallet_account_handle_unavailable_modal_message:
    'Your chosen account handle, %s, is unavailable now. Please use a different one to continue.',
  create_wallet_account_metadata_name: '%s Network',
  create_wallet_account_metadata_category: '%s Activation',
  create_wallet_account_metadata_notes:
    'This transaction paid for activation of your %s wallet. Please wait for a confirmation of this transaction before using your %s wallet. For issues with wallet activation, please email %s',
  create_wallet_account_unfinished_activation_title: 'Wallet Not Activated',
  create_wallet_account_unfinished_activation_message:
    'In order to complete activation of this %s wallet, please choose a unique account name and complete the activation payment. If you already made an activation payment, please wait for that payment to confirm before attempting to use this wallet.',
  cryptocurrency: 'Cryptocurrency',
  activate_wallet_token_transaction_name_category_generic: 'Token Activation',
  activate_wallet_token_transaction_notes_generic: 'Activate token transaction',
  activate_wallet_token_transaction_name_xrp: 'XRP Ledger',
  activate_wallet_token_transaction_notes_xrp:
    'Activate XRP token by enabling Trust Line to issuer',
  activate_wallet_token_scene_title: 'Activate Token',
  activate_wallet_token_scene_tile_title: 'Token to Activate',
  activate_wallet_tokens_scene_tile_title: 'Tokens to Activate',
  activate_wallet_token_scene_body:
    'To send and receive the selected token you will first need to activate it with a blockchain transaction. This transaction will cost the following fee.\n\nPlease confirm using the slider below.',
  activate_wallet_token_scene_body_xrp_extra_point2xrp:
    'Token activation will increase the XRP reserve requirement by 0.2 XRP per token activated.',
  activate_wallet_token_scene_body_algo_extra:
    'Token activation will increase the ALGO reserve requirement by 0.1 ALGO per token activated.',
  activate_wallet_tokens_scene_body:
    'To send and receive the selected tokens you will first need to activate them with one or more blockchain transactions. The transactions in total will cost the following fee shown below. Please confirm using the slider below.',
  activate_wallet_token_insufficient_funds_s:
    'You have insufficient funds to activate this token. You need at least %s to proceed with activation.',
  activate_wallet_tokens_insufficient_funds_s:
    'You have insufficient funds to activate these tokens. You need at least %s to proceed with activation.',
  activate_wallet_token_success:
    'Token successfully activated. It may take a few mins for the activation to be recognized by the network.',
  preparing_fio_wallet: 'Preparing FIO wallet',
  fio_address: 'FIO Address: %s',
  fio_pending_requests: 'Pending Requests',
  fio_sent_requests: 'Sent Requests',
  fio_src_wallet: 'Pay From Wallet',
  submit: 'Submit',
  login: 'Login',
  help_build: 'Build',
  help_modal_title_thanks: 'Thanks for using %1$s!',
  help_version: 'Version',
  help_faq: 'Knowledge Base',
  help_faq_text: 'Commonly asked questions',
  help_live_chat: 'Live Chat',
  help_live_chat_text: 'Quick help from a live agent',
  help_live_chat_authorize_device:
    'I need help authorizing this device to log in.',
  help_live_chat_authorize_device_1s:
    'I need help authorizing this device to log in. My Lock ID is %1$s.',
  help_call_agent: 'Call for Assistance',
  help_call_agent_text: 'Our agents are also available by phone',
  help_official_site: 'Visit Official Site',
  help_official_site_text: 'Learn more about %1$s',
  loading: 'Loading…',
  percent_complete_1s: '%1$s Complete',
  sync_status_title: 'Sync in Progress',
  sync_status_blocks: 'Syncing blocks %1$s/%2$s',
  ecash_split_confirm_title: 'Split to eCash',
  ecash_split_confirm_message:
    "This creates an eCash (ECX) wallet from this Bitcoin wallet's keys. Once it syncs, Edge sends any ECX to itself in a replay protection transaction, so your BTC and ECX can be spent separately. This costs a small ECX network fee. Until that transaction confirms, sending from this Bitcoin wallet can also move your ECX.",
  ecash_split_pending_title: 'eCash Split Pending',
  ecash_split_pending_body:
    'An eCash (ECX) wallet split from this wallet is still separating its coins. Until its replay protection transaction confirms, sending from this wallet can also move your ECX. Wait for it to confirm before sending.',
  ecash_split_unsent_body:
    'An eCash (ECX) wallet split from this wallet has not sent its replay protection transaction yet. Edge sends it once that wallet finishes syncing. Until it confirms, sending from this wallet can also move your ECX.',
  large_utxo_wallet_title: 'Large Tx History',
  large_utxo_wallet_body:
    'Syncing may take a while. Keep this wallet open, as the balance may be inaccurate until it finishes.',
  validating: 'Validating…',
  high_fee_warning_confirm_send: 'Confirm Send',
  mining_fee_custom_label_choice: 'Custom',
  mining_fee_high_label_choice: 'High',
  mining_fee_low_label_choice: 'Low',
  mining_fee_standard_label_choice: 'Optimal',
  received: 'Received',
  request_deprecated_header: 'Support for %1$s has been deprecated.',
  request_deprecated_currency_code:
    'Please extract the private keys and import into a %1$s supporting wallet. If you need assistance please submit a support ticket below.',
  request_qr_email_title: 'Pay with %1$s:',
  request_email_subject: '%1$s %2$s Request',
  request_qr_your_wallet_address: 'Your Wallet Address',
  request_qr_your_wrapped_segwit_address: 'Your Wrapped-Segwit Address',
  request_qr_your_legacy_address: 'Your Legacy Address',
  request_qr_your_segwit_address: 'Your Segwit Address',
  request_qr_your_sapling_address: 'Your Sapling Address (shielded)',
  request_qr_your_transparent_address:
    'Your Transparent Address (auto-shielded)',
  request_qr_your_unified_address: 'Your Unified Address (shielded)',
  request_review_question_title: 'Enjoying %1$s?',
  request_review_question_subtitle: 'Please give us a review',
  request_review_answer_no: 'No Thanks',
  request_review_answer_yes: 'Review Now',
  request_review_android_page_link:
    'https://play.google.com/store/apps/details?id=co.edgesecure.app&hl=en_US',
  search_wallets: 'Search Wallets',
  search_tokens: 'Search Tokens',
  search_assets: 'Search Assets',
  select_wallet: 'Select Wallet',
  select_wallet_to_send_from: 'Select Wallet to Send From',
  send_confirmation_calculating_fee: 'Calculating Fee',
  send_confirmation_slide_to_confirm: 'Slide to Confirm',
  send_confirmation_button_confirm: 'Confirm',
  send_confirmation_balance: 'Balance',
  send_confirmation_zero_amount_title: 'Send Zero Amount?',
  send_confirmation_zero_amount_message:
    "You're about to send a transaction with a zero amount. Network fees (gas) will still be charged. Are you sure you want to continue?",
  send_confirmation_algo_recipient_not_activated_s:
    'Recipient must first activate %1$s before they can receive funds.',
  send_confirmation_eos_error_cpu:
    'Insufficient CPU available to send EOS transaction. Please wait 1-3 days for CPU to recharge.',
  send_confirmation_eos_error_net:
    'Insufficient NET available to send EOS transaction. Please wait 1-3 days for NET to recharge.',
  send_confirmation_eos_error_ram:
    'Insufficient RAM available to send EOS transaction. Please see edge.app/eos for details on how to resolve.',
  send_scan_edge_login_success_title: 'Edge Login Successful',
  send_scan_edge_login_success_message:
    'To continue, please return to the browser or application that requested the Edge Login.',
  send_confirmation_fee_modal_alert_title: 'High Fee Warning',
  send_confirmation_fee_modal_alert_message_fragment:
    'The network is currently congested. Transactions fees may be more expensive (%s) and may take longer than usual to confirm.',
  send_confirmation_fee_modal_alert_message_fragment_eth:
    'Using too low of a fee can result in a failed transaction and loss of the fee spent.',
  sent: 'Sent',
  transaction_failure: 'Transaction Failure',
  transaction_failure_message: '%s.',
  transaction_failure_504_message: '504 Server Timeout - Retry Transaction',
  transaction_success: 'Transaction Success',
  transaction_success_message: 'Your transaction has been successfully sent.',
  send_broadcast_failure_title: 'Transaction Status Unknown',
  send_broadcast_failure_message_s:
    'The network returned an error while broadcasting this transaction, but it may still have gone through. Before trying again, check the transaction in a block explorer or wait for a confirmation email from the recipient or service. Sending again could result in a duplicate payment.\n\nError: %s',
  send_broadcast_post_error_message_s:
    'This transaction was broadcast to the network, but an error occurred afterwards. Check a block explorer to confirm its status. Sending again could result in a duplicate payment.\n\nError: %s',
  send_confirmation_slider_locked: 'Send Attempted',
  incorrect_pin: 'Incorrect PIN',
  invalid_spend_request: 'Invalid Spend Request',
  invalid_custom_fee: 'Minimum custom fee is',
  guest_account_id_1s: 'Guest Account (%1$s)',
  settings_detect_tokens: 'Detect & Enable Tokens',
  settings_enable_detected_tokens_toast: 'Enabled detected tokens',
  settings_no_detected_tokens_toast: 'No balances found on disabled tokens',
  settings_account_title_cap: 'Account',
  settings_asset_settings: 'Asset Settings',
  settings_button_change_password: 'Change Password',
  settings_button_change_username: 'Change Username',
  settings_developer_mode: 'Developer Mode',
  settings_debug_title: 'Debug',
  settings_debug_nodes_servers: 'Nodes & Servers',
  settings_debug_engine_dump: 'Engine dataDump',
  settings_debug_logs: 'Info/Activity Logs',
  settings_debug_refresh_logs: 'Refresh',
  settings_debug_active_servers: 'Active Servers',
  settings_debug_info_servers: 'Info-Server Added',
  settings_debug_custom_servers: 'User Added',
  settings_debug_user_settings: 'User Settings',
  settings_debug_network_config: 'Network Config',
  settings_debug_no_wallets: 'No wallets available',
  settings_debug_info_log: 'Info Log',
  settings_debug_activity_log: 'Activity Log',
  settings_debug_no_logs: 'No logs available',
  settings_debug_info_log_dev: 'Not available in __DEV__',
  settings_debug_long_press_hint: 'Long press any header to copy',
  settings_debug_copied_1s: 'Copied: %1$s',
  settings_verbose_logging: 'Verbose Logging',
  settings_theme: 'Theme',
  settings_theme_light: 'Light',
  settings_theme_dark: 'Dark',
  settings_theme_system: 'System',
  button_disable_animations: 'Disable Animations',
  settings_button_contacts_access_permission: 'Contacts Access',
  settings_button_lock_settings: 'Tap to Lock Account Settings',
  settings_button_password_recovery: 'Set Up Password Recovery',
  settings_button_logout: 'Logout',
  settings_button_pin: 'Change PIN',
  settings_exchange_settings: 'Exchange Settings',
  settings_exchange_instruction:
    'Enable or disable the exchange providers available to you',
  settings_marketing_notifications_switch: 'Enable Marketing Alerts',
  settings_price_notifications_switch: 'Enable Price Alerts',
  settings_hide_spam_transactions: 'Hide spam transactions',
  settings_default_screen_title: 'Show Screen on Login',
  settings_default_screen_home: 'Home',
  settings_default_screen_assets: 'Assets',
  settings_developer_options_force_la: 'Force Light Account Creation',
  swap_fixed_to_unavailable_toast:
    'No provider can quote an exact receive amount for this pair. Your send amount is fixed instead, at about the same value.',
  settings_developer_options_sliders_as_buttons: 'Replace Sliders with Buttons',
  swap_preferred_header: 'Preferred Exchange',
  swap_preferred_cheapest: 'Pick best price',
  swap_preferred_dex: 'Prefer Decentralized',
  swap_preferred_cex: 'Prefer Centralized',
  swap_options_header_decentralized: 'Decentralized\nNo personal info required',
  swap_options_header_centralized: 'Centralized\nMay require personal info',
  swap_preferred_instructions:
    'When multiple exchanges can fill an order, prefer:',
  swap_preferred_promo_instructions:
    'When multiple exchanges can fill an order, the current promotion always prefers:',
  swap_token_no_enabled_exchanges_2s:
    'No enabled exchanges support %1$s (on %2$s) at this time',
  swap_minimum_receive_amount: 'Min Receive Amount',
  swap_price_impact_warning_title: 'High Price Impact',
  swap_price_impact_warning_body:
    'This swap rate is significantly less favorable than the current market rate.',
  swap_price_impact_fee_warning_title: 'High Price Impact',
  swap_price_impact_fee_warning_body:
    'This swap rate is significantly less favorable than the current market rate. High network fees relative to the swap amount are a contributing factor.',
  swap_minimum_amount_1s: 'Min %1$s',
  settings_button_clear_logs: 'Clear Logs',
  send_to_1s: 'Send to %1$s',
  settings_button_export_logs: 'Export Logs',
  settings_button_setup_two_factor: 'Set Up 2-Factor Security',
  settings_button_unlock_settings: 'Tap to Unlock Account Settings',
  settings_button_use_touchID: 'Use TouchID',
  settings_button_use_faceID: 'Use FaceID',
  settings_button_use_biometric: 'Use Biometric',
  settings_days: 'Day(s)',
  settings_denominations_title: 'Denominations',
  settings_custom_nodes_title: 'Custom Servers',
  settings_custom_servers_title: 'Custom %s Servers',
  settings_blockbook: 'Blockbook',
  settings_electrum: 'Electrum',
  settings_monero: 'Monero LWS Server',
  settings_monero_edge_lws: 'Edge LWS',
  settings_monero_custom: 'Custom Light Wallet Server',
  settings_monero_custom_lws: 'Custom LWS',
  settings_monero_edge_lws_imported_wallet_error:
    'Edge LWS is not available for imported wallets. Use a custom LWS or Full Node instead.',
  settings_monero_lws_info:
    'Edge uses Monero Light Wallet Servers (LWS) to scan for transactions. For enhanced privacy, you can run your own Monero LWS.',
  settings_monerod: 'Monerod Server',
  settings_monerod_edge_full_node: 'Edge Full Node',
  settings_monerod_custom_full_node: 'Custom Full Node',
  settings_network_privacy_title: 'Network Privacy',
  settings_network_privacy_default: 'Standard (IP is visible)',
  settings_network_privacy_nym_mixnet: 'Nym Mixnet',
  settings_privacy_settings: 'Privacy Settings',
  settings_nym_mixnet_title: 'Nym Mixnet',
  settings_nym_mixnet_warning_title: 'Nym mixnet on',
  settings_nym_mixnet_warning_body: `Protecting your privacy — transaction can take a minute or longer before it's ready to broadcast.`,
  settings_nym_multi_asset_warning_title: 'Nym Performance Notice',
  settings_nym_multi_asset_warning_body:
    'Enabling Nym Mixnet on multiple assets at once may slow down sends and delay balance updates.',
  settings_nym_mixnet_description:
    'The Nym mixnet encrypts and routes your internet traffic through a decentralized network of nodes to obfuscate your data and IP address. Note that use of the mixnet may slow down network traffic and delay accurate balances and transactions. Select which services to use with the mixnet:',
  settings_hours: 'Hour(s)',
  settings_minutes: 'Minute(s)',
  settings_modal_export_logs_warning:
    'Do not enter seeds, private keys, password or other sensitive information',
  settings_modal_export_logs_directions:
    'Select whether to share logs with Edge or export logs to your device.',
  settings_modal_clear_logs_message:
    'Are you sure you want to clear all logs on this device?',
  settings_modal_clear_logs_success: 'Logs have been cleared',
  settings_modal_send_logs_success: 'Logs have been sent',
  settings_modal_send_logs_failure: 'Sending logs has failed',
  settings_modal_send_logs_clock_error:
    'Logs could not be sent because your device clock is wrong. Turn on automatic date & time in your system settings and try again.',
  settings_modal_share_logs_failure: 'Sharing logs has failed',
  settings_modal_send_unsafe:
    'These logs appear to contain sensitive information, such as private keys and addresses, that could result in the loss of funds. Therefore, it is not safe to send these logs to Edge servers.',
  settings_modal_send_logs_label: 'Type Notes Here',
  settings_options_title_cap: 'Options',
  settings_seconds: 'Second(s)',
  settings_title_auto_logoff: 'Auto Log Off After',
  settings_title_currency: 'Default Currency',
  settings_title_pin_login: 'PIN Re-login',
  settings_title: 'Settings',
  settings_enable_custom_nodes: 'Enable Custom Servers',
  settings_add_custom_node: 'Add Custom Server',
  settings_edit_custom_node: 'Edit Custom Server',
  settings_custom_node_url: 'Node URL',
  settings_promotion_affiliation_header: 'Affiliation Program',
  settings_promotion_header: 'Promotion Codes',
  settings_promotion_add: 'Add promotion code',
  settings_promotion_device_normal: 'This application was installed normally.',
  settings_promotion_device_installer: 'This application was installed via %s.',
  settings_promotion_device_currencies:
    'New accounts will have wallets for: %s',
  settings_promotion_account_normal: 'This account was created normally.',
  settings_promotion_account_installer: 'This account was created via %s.',
  settings_not_saved_synced_unreadable:
    'Your settings could not be saved, because your account’s settings could not be read.',
  settings_not_saved_unreadable_file:
    'Your settings could not be saved, because this device’s settings storage could not be read or written. The values shown are the defaults rather than yours.',
  settings_notifications: 'Notifications',
  settings_currency_notifications_percent_change_hour:
    '%1$s%% change within 1 hour',
  settings_currency_notifications_percent_change_hours:
    '%1$s%% change within %2$s hours',
  skip: 'Skip',
  staking_change_add_header: 'Stake %s',
  staking_change_add_amount_title: 'Amount to stake',
  staking_change_explaner1:
    'Stake your coins to earn passive income on your funds',
  staking_change_explaner2:
    'Staked coins are unusable for the duration of the stake',
  staking_change_remove_header: 'Unstake %s',
  staking_change_remove_amount_title: 'Amount to unstake',
  staking_change_remove_unlock_date: 'Unlock date',
  staking_change_unlock_explainer_title: 'Unstaked Funds',
  staking_change_unlock_explainer1:
    'Unstaked funds are not immediately available. ',
  staking_change_unlock_explainer2:
    'These continue to be locked and unusable for 7 days after you unstake the funds.',
  staking_discover: 'Discover',
  staking_earning_pools: 'Earning Pools',
  staking_earn_crypto: 'Earn Crypto',
  staking_earn_crypto_footer: 'Stake crypto for passive returns',
  staking_overview_header: 'Stake %s',
  staking_overview_explainer: 'You have the following funds staked:',
  staking_portfolio: 'Portfolio',
  staking_locked_title: 'Unstaked and locked until %1$s',
  staking_unstake_funds_button: 'Unstake',
  staking_status: '%1$s locked (%2$s)',
  staking_success: 'Successfully staked',
  staking_unstake_success: 'Successfully unstaked',
  staking_estimated_rewards: 'Estimated Rewards',
  staking_estimated_return: 'Estimated Return: %1$s APY',
  staking_estimated_return_up_to: 'Estimated Return: up to %1$s APY',
  staking_no_fio_address_error: 'Unable to stake without a FIO addresses',
  staking_no_bundled_txs_error:
    'Not enough bundled transactions for FIO address %1$s',
  string_i_agree: 'I Agree',
  string_expires: `Expires`,
  string_decline: 'Decline',
  string_cancel_cap: 'Cancel',
  string_close_cap: 'Close',
  string_cancel: 'CANCEL',
  string_ok_cap: 'OK',
  clock_skew_title: 'Device clock is wrong',
  clock_skew_message:
    'Your device time differs from our servers by more than two minutes. Turn on automatic date & time in your system settings so one-time codes and other time-based features keep working.',
  string_forget: 'Forget',
  string_delete: 'Delete',
  string_keep: 'Keep',
  string_archive: 'Archive',
  string_archive_wallet: 'Archive Wallet',
  satPerByte: 'Satoshi Per Byte',
  go_to_parent_wallet: 'Go to Parent Wallet',
  gasLimit: 'Gas Limit',
  gasPrice: 'Gas Price (Gwei)',
  string_disable: 'Disabled',
  string_done_cap: 'Done',
  string_included: 'Included',
  string_first_amoy_wallet_name: 'My Amoy',
  string_first_ethereum_wallet_name: 'My Ether',
  string_first_ethereum_classic_wallet_name: 'My Ethereum Classic',
  string_first_ethereum_pow_wallet_name: 'My Ethereum POW',
  string_first_arbitrum_wallet_name: 'My Arbitrum',
  string_first_base_wallet_name: 'My Base',
  string_first_filecoin_wallet_name: 'My Filecoin',
  string_first_filecoin_fevm_wallet_name: 'My Filecoin FEVM',
  string_first_filecoin_fevm_calibratio_wallet_name:
    'My Filecoin FEVM (Calibration)',
  string_first_bitcoin_wallet_name: 'My Bitcoin',
  string_first_bitcoin_testnet_wallet_name: 'My Bitcoin Testnet',
  string_first_bitcoin_testnet4_wallet_name: 'My Bitcoin Testnet4',
  string_first_bitcoincash_wallet_name: 'My Bitcoin Cash',
  string_first_bitcoin_sv_wallet_name: 'My Bitcoin SV',
  string_first_bitcoin_gold_wallet_name: 'My Bitcoin Gold',
  string_first_dash_wallet_name: 'My Dash',
  string_first_digibyte_wallet_name: 'My DigiByte',
  string_first_ecash_wallet_name: 'My eCash',
  string_first_ecash_bitcoin_wallet_name: 'My eCash (ECX)',
  string_first_ecash_bitcoin_betanet_wallet_name: 'My eCash Betanet',
  string_first_eos_wallet_name: 'My EOS',
  string_first_holesky_wallet_name: 'My Holesky',
  string_first_hyperevm_wallet_name: 'My HyperEVM',
  string_first_telos_wallet_name: 'My Telos',
  string_first_wax_wallet_name: 'My Wax',
  string_first_feather_coin_wallet_name: 'My Feather Coin',
  string_first_fio_wallet_name: 'My FIO',
  string_first_groestlcoin_wallet_name: 'My Groestlcoin',
  string_first_litecoin_wallet_name: 'My Litecoin',
  string_first_cardano_wallet_name: 'My Cardano',
  string_first_cardano_preprod_wallet_name: 'My Cardano Testnet',
  string_first_monad_wallet_name: 'My Monad',
  string_first_monero_wallet_name: 'My Monero',
  string_first_nym_wallet_name: 'My Nym',
  string_first_qtum_wallet_name: 'My Qtum',
  string_first_ripple_wallet_name: 'My XRP',
  string_first_smartcash_wallet_name: 'My SmartCash',
  string_first_ufo_wallet_name: 'My UFO',
  string_first_vertcoin_wallet_name: 'My Vertcoin',
  string_first_ravencoin_wallet_name: 'My Ravencoin',
  string_first_zcoin_wallet_name: 'My Firo',
  string_first_stellar_wallet_name: 'My Stellar',
  string_first_tezos_wallet_name: 'My Tezos',
  string_first_axelar_wallet_name: 'My Axelar',
  string_first_coreum_wallet_name: 'My TX',
  string_first_cosmoshub_wallet_name: 'My Cosmos Hub',
  string_first_osmosis_wallet_name: 'My Osmosis',
  string_first_sui_wallet_name: 'My Sui',
  string_first_ton_wallet_name: 'My Toncoin',
  string_first_thorchainrune_wallet_name: 'My Thorchain',
  string_first_thorchainrunestagenet_wallet_name: 'My Thorchain Stagenet',
  string_first_rsk_wallet_name: 'My Rootstock',
  string_first_bnb_wallet_name: 'My BNB',
  string_first_binance_smart_chain_wallet_name: 'My Binance Smart Chain',
  string_first_eboost_wallet_name: 'My eBoost',
  string_first_celo_wallet_name: 'My Celo',
  string_first_solana_wallet_name: 'My Solana',
  string_first_piratechain_wallet_name: 'My Pirate',
  string_first_pivx_wallet_name: 'My PIVX',
  string_first_zano_wallet_name: 'My Zano',
  string_first_zcash_wallet_name: 'My Zcash',

  // Zcash Orchard -> Ironwood (NU6.3) migration (v1: recommended sweep via
  // the ordinary send scene — not framed as mandatory, because Orchard stays
  // spendable post-fork and drains passively through ordinary spends).
  // Per ZIP 318 the entry point states the Orchard-pool balance at risk, and
  // per ZIP 315 it discloses that the migrated amount becomes public before
  // any funds leave the pool.
  zcash_migration_recommended_title: 'Ironwood Upgrade',
  zcash_migration_recommended_body_1s:
    "Zcash's Ironwood network upgrade added a new shielded pool, Ironwood, and %s of your funds is still in the older Orchard pool. Funds will migrate as you create transactions or you can migrate them all in a single transaction to yourself. The amount you move will be publicly visible on the blockchain. Your funds stay safe and spendable either way.",
  zcash_migration_recommended_button: 'Migrate',
  zcash_migration_learn_more_button: 'Learn more',
  zcash_migration_info_tile_label: 'Ironwood migration',
  zcash_migration_info_tile_value:
    'This send migrates your Orchard-pool ZEC to your own address in the new Ironwood pool, leaving your other funds untouched. The amount is your Orchard balance minus the network fee, and it will be publicly visible on the blockchain.',
  zcash_migration_tx_notes: 'Ironwood migration',
  string_first_tron_wallet_name: 'My Tron',
  string_first_doge_wallet_name: 'My Doge',
  string_first_fantom_wallet_name: 'My Fantom',
  string_first_hedera_wallet_name: 'My Hedera',
  string_first_polkadot_wallet_name: 'My Polkadot',
  string_first_liberland_wallet_name: 'My Liberland',
  string_first_polygon_wallet_name: 'My Polygon',
  string_first_pulsechain_wallet_name: 'My PulseChain',
  string_first_avalanche_wallet_name: 'My Avalanche',
  string_first_optimism_wallet_name: 'My Optimism',
  string_first_bobevm_wallet_name: 'My BOB',
  string_first_botanix_wallet_name: 'My Botanix',
  string_first_mayachain_wallet_name: 'My MAYAChain',
  string_first_algorand_wallet_name: 'My Algorand',
  string_first_zksync_wallet_name: 'My zkSync',
  string_first_abstract_wallet_name: 'My Abstract',
  string_first_sepolia_wallet_name: 'My Sepolia',
  string_first_sonic_wallet_name: 'My Sonic',
  string_first_opbnb_wallet_name: 'My opBNB',
  string_first_robinhood_wallet_name: 'My Robinhood Chain',
  string_first_arc_wallet_name: 'My Arc',
  my_crypto_wallet_name: 'My %s',
  string_help: 'Help',
  string_exit: 'Exit',
  string_next: 'NEXT',
  string_next_capitalized: 'Next',
  string_no_name: 'No name',
  string_ok: 'OK',
  string_paste: 'Paste',
  string_rename: 'Rename',
  string_resync: 'Resync',
  string_save: 'Save',
  unsaved_changes_discard: 'Discard',
  unsaved_changes_message:
    'You have unsaved changes. Would you like to save or discard them?',
  unsaved_changes_title: 'Unsaved Changes',
  string_share: 'Share',
  string_to_capitalize: 'To',
  string_show_balance: 'Show Balance',
  string_amount: 'Amount',
  string_value: 'Value',
  string_tap_next_for_quote: 'Tap "Next" for Quote',
  string_tap_to_edit: 'Tap to edit',
  string_rate: 'Rate',
  string_got_it: 'Got it!',
  exchange_rates_loading: 'Exchange Rates Loading...',
  exchange_rate_loading_singular: 'Exchange Rate Loading...',
  string_master_private_key: 'Master Private Key',
  string_add_edit_tokens: 'Add / Edit Tokens',
  string_get_raw_keys: 'Get Raw Keys',
  string_raw_keys: 'Raw Keys',
  string_verify: 'Verify',
  title_create_wallet_select_crypto: 'Choose Wallets to Add',
  title_create_wallet_select_fiat: 'Select Fiat',
  title_change_mining_fee: 'Change Mining Fee',
  title_change_password: 'Change Password',
  title_change_pin: 'Change PIN',
  title_change_username: 'Change Username',
  title_set_duress_pin: 'Set Duress PIN',
  title_create_wallet: 'Create Wallet',
  title_create_wallet_from_seed: 'Create Wallet From Seed',
  title_create_wallets: 'Create Wallets',
  title_export_transactions: 'Export Transactions',
  title_edge_login: 'Edge Login',
  title_exchange: 'Exchange',
  title_fio_sent_request_details: 'Sent Request Details',
  title_fio_address_settings: 'Reload and Transfer',
  title_fio_domain_settings: 'Domain Settings',
  title_fio_add_bundled_txs: 'Reload Bundled Transactions',
  title_fio_renew_domain: 'Renew FIO Domain',
  title_fio_renew: 'Renew',
  title_fio_make_public_domain: 'Make Domain Public',
  title_fio_make_private_domain: 'Make Domain Private',
  title_fio_transfer_domain: 'Transfer FIO Domain',
  title_fio_transfer_address: 'Transfer Handle',
  title_fio_address: 'FIO Crypto Handles',
  title_fio_names: 'FIO Names',
  title_fio_domains: 'FIO Domains',
  title_fio_address_confirmation: 'Register FIO Crypto Handle',
  title_fio_requested: 'Requested',
  title_fio_connect_to_wallet: 'Connect to Wallet',
  title_fio_disconnect_wallets: 'Disconnect Wallets',
  title_edit_token: 'Edit Token',
  title_add_token: 'Add Token',
  title_password_recovery: 'Password Recovery',
  transaction_details_bought_1s: 'Buy %1$s',
  title_select_region: 'Select Region',
  title_select_payment_method: 'Select Payment Method',
  transaction_details_sold_1s: 'Sell %1$s',
  title_otp: '2-Factor Security',
  title_register_fio_address: 'Register FIO Address',
  title_register_fio_domain: 'Register FIO Domain',
  title_settings: 'Settings',
  title_promotion_settings: 'Promotion Settings',
  title_terms_of_service: 'Terms of Service',
  title_assets: 'Assets',
  title_markets: 'Markets',
  title_wallets: 'Wallets',
  title_dev_tab: 'Dev Tab',
  title_buy: 'Buy',
  title_sell: 'Sell',
  title_map: 'Map',
  no_exchanges_available: 'No Exchanges Enabled',
  check_exchange_settings: 'Please enable them in your Exchange Settings.',
  amount_above_limit:
    'Amount is above the max limit of %1$s %2$s. This max limit is subject to change based on market conditions',
  amount_below_limit:
    'Amount is below the min limit of %1$s %2$s. This min limit is subject to change based on market conditions',
  no_amount_below_limit:
    'Amount is below the min limit. Try again with a higher amount or enable more providers in Settings → Exchange Settings',
  no_amount_above_limit:
    'Amount is above the max limit. Try again with a lower amount or enable more providers in Settings → Exchange Settings',
  trade_currency: 'Trade',
  trade_s: 'Trade %1$s',
  swap_s_to_from_crypto: 'Swap %1$s to/from another crypto',
  transaction_details: 'Transaction Details',
  transaction_details_category_title: 'Category',
  transaction_details_payee: 'Payee',
  transaction_details_payer: 'Payer',
  transaction_details_recipient: 'Recipient',
  transaction_details_sender: 'Sender',
  transaction_details_person_name: '%s Name',
  transaction_details_person_input_title_1s: 'Enter a %1$s',
  transaction_details_crypto_amount: '%s Amount',
  transaction_details_amount_in_fiat: 'Amount in %s',
  transaction_details_amount_current_price: 'Amount at Current Price',
  transaction_details_view_advanced_data: 'View Advanced Transaction Data',
  transaction_details_tx_id_modal_title: 'Transaction ID',
  transaction_details_show_advanced_block_explorer: 'Show in Block Explorer',
  transaction_history_permission:
    'Would you like to share the entire transaction history of %s with this partner?',
  transaction_details_error_invalid: 'Invalid Transaction',
  sub_category_label: 'Sub-category',
  transaction_details_recipient_address: 'Recipient Address',
  transaction_details_recipient_addresses: 'Recipient Addresses',
  transaction_details_exchange_deposit_address: 'Exchange Deposit Address',
  transaction_details_advance_details_header: 'Advanced Details',
  transaction_details_advance_details_fee_setting: 'Fee Setting',
  transaction_details_advance_details_device: 'Device',
  transaction_details_advance_details_fee_used: 'Fee Used',
  transaction_details_advance_details_show_explorer: 'Show in Explorer',
  transaction_details_advance_details_raw_txbytes: 'Raw Transaction Bytes',
  transaction_details_advance_details_accelerate: 'Accelerate this transaction',
  transaction_details_advance_details_txSecret: 'Transaction Key',
  transaction_details_advance_details_payment_proof: 'Payment Proof',
  transaction_details_advance_details_satpervbyte: 'Sats / VByte',
  transaction_details_advance_details_gasprice: 'Gas Price Gwei',
  transaction_details_advance_details_gaslimit: 'Gas Limit',
  transaction_details_advance_details_minertip: 'Miner Tip Gwei',
  transaction_details_accelerate_transaction_header: 'Accelerate Transaction',
  transaction_details_accelerate_transaction_instructional:
    'This will resend your transaction with its fee doubled to help prioritize it for network confirmation. Please review new fee amount before confirming.',
  transaction_details_accelerate_transaction_instructional_recipient:
    'This will resend this transaction with its fee doubled to help prioritize it for network confirmation. Please review the recipient, amount, and new fee before confirming.',
  transaction_details_accelerate_transaction_recipient_title:
    'Recipient Address',
  transaction_details_accelerate_transaction_amount_title: 'Send Amount',
  confirm_finish: 'Confirm & Finish',
  transaction_details_accelerate_transaction_old_fee_title: 'Old Fee',
  transaction_details_accelerate_transaction_new_fee_title: 'New Fee',
  transaction_details_accelerate_transaction_slider_disabled:
    'Unable to Accelerate Transaction',
  transaction_details_accelerate_transaction_fee_too_low:
    'Accelerated transaction fee is too low. Fee has been updated. Please try again.',
  transaction_details_accelerate_transaction_sent:
    'Your transaction has been accelerated.',
  transaction_details_accelerate_transaction_lower_amount_tx_title:
    'Lower Send Amount',
  transaction_details_accelerate_transaction_lower_amount_tx_message: `In order to accelerate this transaction, the recipient's amount will be lower due to insufficient balance to cover the new fee.`,
  transaction_details_empty_note_placeholder: 'Tap to Add Note (Optional)',
  transaction_details_exchange_details: 'Exchange Details',
  transaction_details_exchange_service: 'Exchange Service',
  transaction_details_exchange_order_id: 'Order ID',
  transaction_details_exchange_source_wallet: 'Source Wallet',
  transaction_details_exchange_destination_wallet: 'Destination Wallet',
  transaction_details_exchange_exchange_address: 'Exchange Address',
  transaction_details_exchange_exchange_unique_id: 'Exchange Unique ID',
  transaction_details_exchange_payout_address: 'Payout Address',
  transaction_details_exchange_refund_address: 'Refund Address',
  transaction_details_exchange_status_page: 'Exchange Status Page',
  transaction_details_exchange_support: 'Exchange Support',
  transaction_details_exchange_support_request: '%s Support Request',
  transaction_details_fee_warning: 'High Network Fees',
  transaction_details_swap: 'Swap Funds',
  transaction_details_swap_and_send: 'Swap & Send',
  transaction_details_stealth_send: 'Stealth Send',
  transaction_details_stealth_swap: 'Stealth Swap',
  transaction_details_stealth_swap_and_send: 'Stealth Swap & Send',
  transaction_details_swap_network_fee: 'Swap Network Fee',
  transaction_details_swap_order_cancel: 'Swap Order Cancelled',
  transaction_details_swap_order_post: 'Swap Order Opened',
  transaction_details_swap_order_fill: 'Swap Order Filled',
  transaction_details_claim: 'Claim Staked Funds',
  transaction_details_claim_order: 'Claim Order',
  transaction_details_gift_card: 'Gift Card Purchase',
  transaction_details_stake: 'Stake Funds',
  transaction_details_stake_order: 'Stake Order',
  transaction_details_stake_network_fee: 'Stake Network Fee',
  transaction_details_transfer_network_fee: 'Transfer Network Fee',
  transaction_details_unstake: 'Unstake Funds',
  transaction_details_unstake_network_fee: 'Unstake Network Fee',
  transaction_details_unstake_order: 'Unstake Order',

  transaction_details_swap_to_subcat_1s: 'To %1$s',
  transaction_details_swap_from_subcat_1s: 'From %1$s',
  transaction_details_swap_order_notes_2s: '%1$s to %2$s',
  transaction_details_stake_subcat_1s: 'Stake %1$s',
  transaction_details_stake_subcat_2s: 'Stake %1$s and %2$s',
  transaction_details_stake_order_notes_1s: 'Create Stake %1$s Order',
  transaction_details_stake_order_notes_2s: 'Create Stake %1$s and %2$s Order',
  transaction_details_stake_order_subcat: 'Create Stake Order',
  transaction_details_unstake_order_subcat: 'Create Unstake Order',
  transaction_details_unstake_subcat_1s: 'Unstake %1$s',
  transaction_details_unstake_subcat_2s: 'Unstake %1$s and %2$s',
  transaction_details_unstake_order_notes_1s: 'Create Unstake %1$s Order',
  transaction_details_unstake_order_notes_2s:
    'Create Unstake %1$s and %2$s Order',
  transaction_details_token_approval: 'Token Approval',
  transaction_details_token_approval_subcat: 'Token Approval Fee',
  transaction_details_transfer_funds: 'Transfer Funds',

  my_receive_addresses_title: 'My Receive Addresses',

  category_modal_title: 'Choose a Category',
  transaction_details_notes_title: 'Notes',
  back_button_tap_again_to_exit: 'Please tap BACK again to log out',
  fragment_tx_detail_mining_fee_with_symbol: '+%1$s fee',
  fragment_tx_detail_mining_fee_with_denom: '+%1$f %2$s fee',
  confirm_password_text: 'Confirm Password',

  // OTP settings scene:
  title_otp_enabled: '2FA is enabled',
  title_otp_disabled: 'Protect your account with 2FA',
  otp_description:
    'Two factor authentication (2FA) prevents unauthorized access from other devices, even if your username and password are compromised.',
  otp_description_two:
    'If you download %1$s on a new device, you can allow or deny the login from your current device, or you can enter the 2FA code below.',
  otp_enabled_message:
    'If you lose your phone or uninstall the app, it will take at least 7 days (up to 18 months) to access your account without the 2FA code.',
  otp_disable: 'Disable 2FA',
  otp_enable: 'Enable 2FA',
  otp_show_code: 'Show 2FA code',
  otp_hide_code: 'Hide 2FA code',
  otp_copied_msg: '2FA code successfully copied to clipboard',
  otp_modal_headline: 'Are you sure you want to disable 2FA?',
  otp_modal_body:
    '2FA is recommended to keep your device secure from unauthorized access from other devices.',

  // OTP Modals
  otp_authentication_header: '2FA has been enabled',
  otp_authentication_message:
    '2FA has been enabled. A unique authentication code has been generated. If you lose your phone or uninstall the app, it will take at least 7 days (up to 18 months) to disable 2FA and access your account from another device without the following authentication code.\n\n%s',
  otp_reset_modal_dont_ask: "Don't ask again",
  otp_reset_modal_header: 'Secure Your Account',
  otp_reset_modal_message:
    'Two factor authentication (2FA) prevents unauthorized access from other devices, even if your username and password is compromised. You can scan a QR code or type in an authentication code to seamlessly authorize other devices. Would you like to enable 2FA?',

  // 2fa reset warning modal:
  title_otp_keep_modal: 'Two-Factor Authentication (2FA)',
  otp_modal_reset_description:
    'An attempt to login to your account was made by another device and a 2FA reset has been requested. \n\nIf you did not make the request, click "Keep 2FA". Then go to the "Settings" and change your password and PIN. \n\nIf you did request the reset, \nclick on "Disable 2FA".',
  otp_keep: 'Keep 2FA',

  word_to_in_convert_from_to_string: 'to',

  legacy_address_modal_title: 'Legacy Address Detected',
  legacy_address_modal_warning:
    'You have scanned a legacy format address that may not be for the intended currency as it is indistinguishable from other currency addresses.\n\nSending to this address MAY result in a LOSS of funds!\n\nDo you want to continue?',
  legacy_address_modal_continue: 'Continue',

  password_reminder_card_title: 'Security Check: Tap to verify password.',
  password_reminder_card_body:
    'Your password is required in case of device theft, loss, or app uninstallation.',
  password_reminder_modal_title: 'Verify your password',
  password_reminder_modal_body:
    'To ensure the security of your account.\n\nPlease enter your password below. A successful verification will prevent this warning from appearing for a few logins.',
  password_reminder_check_password: 'Check Password',
  password_reminder_forgot_password: 'I Forgot. Change Password',
  password_reminder_great_job: 'Great job remembering your password.',
  password_reminder_invalid: 'Invalid Password',

  password_recovery_reminder_modal_title: 'Password Recovery Setup',
  password_recovery_reminder_modal_message:
    "You've been accumulating quite a bit of crypto. Would you like to set up your password recovery?",
  password_recovery_reminder_modal_set_up: 'Set Up Now',
  password_check_check_later: 'Later',
  password_check_incorrect_password_title: 'Incorrect Password.',

  password: 'Password',

  buy_crypto_modal_title: 'Wallet Empty',
  buy_crypto_modal_message:
    'Your %s wallet is empty. Would you like to buy %s or exchange another crypto into %s?',
  buy_crypto_modal_message_no_exchange_s:
    'Your %s wallet is empty. Would you like to buy %s?',
  buy_parent_crypto_modal_message_2s:
    '%1$s%2$s is required to send this transaction. Would you like to buy %2$s or exchange another crypto into %2$s?',
  buy_parent_crypto_modal_message_3s:
    '%1$s%2$s (on %3$s) is required to send this transaction. Would you like to buy %2$s or exchange another crypto into %2$s?',
  swap_parent_crypto_modal_message_2s:
    '%1$s%2$s is required to send this transaction. Would you like to exchange another crypto into %2$s?',
  swap_parent_crypto_modal_message_3s:
    '%1$s%2$s (on %3$s) is required to send this transaction. Would you like to exchange another crypto into %2$s?',
  buy_parent_crypto_modal_message_no_exchange_2s:
    '%1$s%2$s is required to send this transaction. Would you like to buy %2$s?',
  buy_parent_crypto_modal_message_no_exchange_3s:
    '%1$s%2$s (on %3$s) is required to send this transaction. Would you like to buy %2$s?',
  buy_crypto_decline: 'Not at this time',
  buy_1s: 'Buy %1$s',
  sell_1s: 'Sell %1$s',
  confirm_buy_1s: 'Confirm Buy %1$s',
  confirm_sell_1s: 'Confirm Sell %1$s',
  buy_crypto_modal_exchange: 'Exchange',
  exchange_crypto_modal_message:
    'Your %s wallet is empty. Would you like to exchange another crypto into %s?',
  private_key_modal_sweep_from_private_address: 'Sweep Funds From Private Key',
  private_key_modal_sweep_from_private_key_message:
    'This process needs an on-chain transaction from the original wallet to %1$s. Mining fees are applied and depend on the network status.',
  private_key_modal_sweep_insufficient_funds:
    'The private key has insufficient funds to cover the onchain fees required by the sweep.',
  private_key_modal_cancel: 'Cancel',
  sweep_private_key_calculate_fee_title: 'Confirm Sweep',
  sweep_private_key_instructions_fragment: `Sweeping assets incurs a network fee for each asset transferred. If you don't have enough funds, you can return and deselect tokens or tap the row for more options.`,
  sweep_private_key_select_crypto_title: 'Choose Assets to Sweep',
  sweep_private_key_no_funds_found: 'No funds found',
  sweep_private_key_syncing_balances: 'Searching for balances...',
  sweep_private_key_syncing_balances_slow:
    'Looking up balances is taking longer than usual.\nPlease wait...',

  restore: 'Restore',
  restore_wallets_modal_title: 'Restore Wallets',
  restore_wallets_modal_body: 'This will restore all selected wallets',
  restore_wallets_modal_confirm: 'Confirm',
  restore_wallets_modal_cancel: 'Cancel',
  older_date: 'Older',

  memo_comment_title: 'Comment',
  memo_destination_tag_title: 'Destination Tag',
  memo_memo_title: 'Transaction Memo',
  memo_text_title: 'Memo Text',
  memo_id_title: 'Memo ID',
  memo_note_title: 'Transaction Note',
  memo_op_return_title: 'OP_RETURN',
  memo_payment_id_title: 'Payment ID',
  memo_comment_label: 'comment',
  memo_destination_tag_label: 'destination tag',
  memo_memo_label: 'memo',
  memo_text_label: 'memo text',
  memo_id_label: 'memo id',
  memo_note_label: 'note',
  memo_op_return_label: 'OP_RETURN',
  memo_payment_id_label: 'paymentId',
  memo_dropdown_option_s: 'Add %s',
  memo_error_text_too_long_s: 'Cannot be longer than %i characters',
  memo_error_number: 'Not a valid number',
  memo_error_number_value_s: 'Cannot be greater than %s',
  memo_error_hex: 'Not valid hexadecimal',
  memo_error_hext_too_long_s: 'Cannot be longer than %i bytes',
  memo_error_hext_too_short_s: 'Cannot be shorter than %i bytes',
  unique_identifier_modal_description:
    'Please enter the %s value to be sent to the recipient of this transaction',
  unique_identifier_modal_confirm: 'Confirm',

  cannot_delete_last_wallet_modal_title: 'Cannot Archive Wallet',
  cannot_delete_last_wallet_modal_message_part_1:
    'At least one wallet required in this account.',
  cannot_delete_last_wallet_modal_message_part_2: `If you'd like to archive this wallet, you'll need to add an additional wallet to this account.`,

  enter_amount_label: 'Enter Amount',
  enter_your_password: 'Enter your password',
  spending_limits: 'Spending Limits',
  spending_limits_tx_title: 'Transaction Spending Limit',
  spending_limits_tx_description: '(Requires PIN above transaction amount)',
  save: 'Save',
  four_digit_pin: '4 Digit PIN',
  pin: 'PIN',
  spending_limits_enter_pin: 'Enter PIN',

  hang_tight: 'Hang tight',
  trying_to_find: 'Searching for the best exchange rate...',
  mining_fee: 'Max network fee',
  scan_camera_missing_qrcode: 'No QR code detected in images provided.',
  scan_camera_permission_denied:
    'To scan a QR Code, please enable Camera access in Settings',
  scan_camera_no_matching_wallet:
    'You have no matching wallets to handle this link',
  open_settings: 'Open Settings',
  ss_geolock: 'Location restricted. Unable to complete exchange.',
  ss_unable: 'No enabled exchanges support %1$s to %2$s.',
  ss_same_address_upgrade_created_3s:
    '%1$s→%2$s upgrades require the same address for both wallets. %3$s has been created. Please try your upgrade again.',
  ss_same_address_upgrade_selected_3s:
    '%1$s→%2$s upgrades require the same address for both wallets. %3$s has been selected. Please try your upgrade again.',
  account: 'Account',
  forget_account_title: 'Forget Account',
  forget_account_message_common:
    'Are you sure you want to forget the account %1$s from this device? PIN login will no longer work and you will need to login with your username and password.\n\nIf 2FA is enabled for this account, you will need to either enter your 2FA code or be locked out for at least 7 days (up to 18 months) before being able to regain access.',
  no: 'No',
  yes: 'Yes',
  swap_terms_accept_button: 'Accept',
  swap_terms_reject_button: 'Reject',
  swap_terms_kyc_link: 'AML/KYC',
  swap_terms_privacy_link: 'Privacy Policy',
  swap_terms_terms_link: 'Terms of Use',
  swap_terms_statement:
    'This exchange may require you to verify your identity to complete this trade. Please review the terms below and tap Accept to continue or Reject to stop receiving quotes from this exchange.',
  alert_deep_link_no_wallet:
    'No wallets exist that support %1$s. You can create a wallet for %2$s by tapping + on the Wallet List screen.',
  alert_deep_link_no_wallet_for_uri: 'No wallets exist that support this link.',
  // An edge://e2e/stack link saved a test stack, used from the next launch:
  e2e_stack_set_1s: 'Test stack set: %1$s',
  e2e_stack_restart_message: 'Close and reopen the app to use it.',
  // The same link while a login is saved on the device, or logged in:
  e2e_stack_refused_title: 'Test stack not set',
  e2e_stack_refused_message:
    'A test stack can only be set on an app with no saved logins. Delete and reinstall the app, or clear its data, then open the link again.',
  // An edge://e2e/component link opened in the running app:
  e2e_component_restart_message: 'Close the app, then open this link again',
  // The Help footer line of a build pointed at an end-to-end test stack:
  e2e_stack_label_1s: 'Test stack: %1$s',
  payment_redirect_checking_order: 'Checking sell order...',
  payment_redirect_order_closed_title: 'Sell Order Closed',
  payment_redirect_order_closed_message:
    'This sell order is no longer waiting for a deposit, so nothing was sent. Start a new sell order to continue.',
  payment_redirect_order_paid_title: 'Deposit Already Sent',
  payment_redirect_order_paid_message:
    'The deposit for this sell order was already sent. Edge did not open a second send. Check with the provider for the payout status.',
  payment_redirect_not_owned_title: 'Sell Order Not Recognized',
  payment_redirect_not_owned_message:
    'Edge could not match this sell order to your account. Nothing was sent. Start a new sell order in Edge to continue.',
  payment_redirect_unverified_title: 'Unable to Verify Sell Order',
  payment_redirect_unverified_message:
    'Edge could not confirm this sell order with the provider, so nothing was sent. Check your connection and open the link again, or start a new sell order.',
  load_plugin: 'Load Plugin',
  plugin_url: 'Plugin URL',
  create_wallet_failed: 'Failed to create wallet',
  choose_your_wallet: 'Choose Your Wallet',
  error_creating_wallets:
    'Network timeout occurred trying to create and backup wallets. Please check your network connection and restart app to retry wallet creation.',
  error_must_select_state_province_s: 'Must select state/province for %1$s',
  edge_login_failed: 'Failed to Login',
  edge_login_warning_title: 'Warning!',
  edge_login_warning_irreversible:
    'You are about to grant full access to your account on another device - this action is NOT reversible',
  edge_login_warning_do_not_approve:
    'DO NOT approve a QR code given to you by someone else',
  edge_login_grant_access_button: 'Grant Full Access',
  edge_login_grant_access_countdown_1s: 'Grant Full Access (%1$s)',
  edge_login_fail_stale_qr:
    'The scanned QR code was invalid. \n\nPlease generate a new QR code on the device you intend to log in to and try again.',
  edge_login_fail_message:
    'Could not connect to network. Please check your network connection and try again.',
  edge_login_fetching: 'Fetching Edge Login info...',
  modal_addressexplorer_message: 'Show Address in Block Explorer?',
  quote_centralized_provider: 'Centralized',
  quote_dex_provider: 'DEX',
  quote_exchange_cost: 'Cost',
  quote_fixed_quotes: 'Fixed Quotes',
  quote_partial_settlement: 'Partial Settlement Possible',
  quote_payout_amount: 'Receive',
  quote_selected_quote: 'Selected Quote',
  quote_swap_provider: 'Select Swap Provider',
  quote_variable_quotes: 'Variable Quotes',
  quote_requote_toast: 'This quote is no longer valid. Getting a new one.',
  can_be_partial_quote_title: 'Partial Quote',
  can_be_partial_quote_message: 'This quote may be partially fulfilled.',
  can_be_partial_quote_with_max_body:
    'This swap will create an order to exchange funds at the quoted rate but might only fulfill a portion of your order.\n\nThe order will stay open for %s minutes after which funds that have not been swapped will remain in your source wallet or be returned.',
  can_be_partial_quote_body:
    'This swap will create an order to exchange funds at the quoted rate but might only fulfill a portion of your order.\n\nFunds that fail to swap will remain in your source wallet or be returned.',
  fixed_quote: 'Fixed Quote',
  estimated_quote: 'Estimated Quote',
  estimated_exchange_message:
    'The amount above is an estimate. This exchange may result in less funds received than quoted.',
  buy_sell_crypto_select_country_button: 'Select your region',
  search_region: 'Search region',
  buy_sell_crypto_select_state_button: 'Select your state',
  search_states: 'Search states',
  buy_sell_crypto_no_provider_region:
    "We're sorry but there are no available providers for your region.",
  user_closed_modal_no_wallet: 'User closed modal. No wallet was selected',
  plugin_powered_by_space: 'Powered by ',
  tap_to_change_provider: 'Tap to Change Provider',
  tap_to_view_quote_amount_and_rate: 'Select to view quote',
  failed_to_calculate_quote_rate: 'Failed to calculate quote rate',
  ramp_provider_ip_country_blocked_1s:
    "%1$s doesn't accept connections from the country you're in. It checks where your internet connection is, not the region you chose in Edge.",
  send_from_wallet: 'Send from %s',
  send_to_wallet: 'Receive to %s',
  exchange_slow: 'Locating a swap is taking longer than usual.\nPlease wait...',
  wallet_list_modal_header_parent: 'Parent Wallet',
  wallet_list_modal_header_mru: 'Most Recent Wallets',
  wallet_list_modal_header_other: 'Other Wallets',
  wallet_list_modal_header_same_asset: 'Same Asset',
  wallet_list_modal_header_other_assets: 'Other Assets',
  wallet_list_modal_creating_wallet: 'Creating Wallet. Please Wait',
  wallet_list_modal_enabling_token: 'Enabling Token. Please Wait',
  wallet_list_modal_confirm_s_bank_withdrawal:
    'Borrowing funds for deposit directly into a bank account requires a linked bank account with an %1$s exchange partner. Tap Continue to proceed to link a bank account. (For US users only)',
  fio_address_first_screen_title:
    'Send and Receive with an easy to remember FIO Crypto Handle!',
  fio_address_features:
    '• Works across all tokens and coins\n• Secured from your wallet\n• Completely decentralized',
  fio_address_first_screen_end:
    'Similar to website names, your FIO Crypto Handle can be used to send you tokens/coins without ever having to see or send your public key.',
  fio_domain_reg_text:
    'Note that you need to use FIO to register a Crypto Handle on a custom domain.',
  fio_domain_reg_descr:
    'A FIO Crypto Handle consists of a username and a domain. If you purchase a custom domain, only you will able to register a Crypto Handle on it. Crypto Handle registrations will have to be paid for with FIO tokens from the same wallet which owns the domain.',
  fio_address_reg_free: 'Register Free Handle',
  fio_domain_label: 'FIO Domain',
  fio_domain_free: 'Free',
  fio_address_payment_required_text:
    'This payment is required by the FIO Protocol and not a requirement of %1$s. Each FIO Crypto Handle includes a number of free actions, such as payment requests, where the mining fee is waived. Select a wallet to pay from:',
  fio_domain_wallet_selection_text:
    'FIO Domains require an annual fee. This payment is required by the FIO Protocol and not a requirement of %1$s. The current annual cost is equivalent to %2$s FIO, but may fluctuate in the future. Select a wallet to pay from:',
  fio_address_list: 'Fio Address List',
  fio_address_register_form_field_label: 'FIO Crypto Handle',
  fio_address_register_placeholder: 'Your Crypto Handle name here',
  fio_address_register_screen_not_available: 'Not Available',
  fio_address_register_domain_is_not_public: 'Domain is not public',
  fio_address_register_screen_cant_check: "No internet connection, can't check",
  fio_address_register_default_fio_wallet_name: 'FIO Wallet',
  fio_address_register_no_wallet_name: 'No wallet name',
  fio_address_register_pending:
    'Your %s will be registered as soon as payment is received. Tap FIO Names in few minutes.',
  fio_address_register_pending_free:
    'Your free FIO Address will be registered in a few seconds. Tap FIO Names to see your address.',
  fio_address_register_metadata_name: 'FIO Registration',
  fio_address_register_pay_title:
    'You have already registered a free address for that domain.',
  fio_address_register_pay: 'Payment required to register this address.',
  fio_address_confirm_screen_label: 'FIO Address',
  fio_address_confirm_screen_free_label: 'Free',
  fio_address_confirm_screen_fio_label: 'FIO',
  fio_address_confirm_screen_balance_label: 'Available FIO Balance',
  fio_address_confirm_screen_disabled_slider_label: 'Not enough FIO',
  fio_address_details_screen_alert_title: 'FIO Address Created',
  fio_address_details_screen_alert_message:
    'Your FIO Address is now registered and ready for use.',
  fio_address_details_screen_alert_button: 'View Details',
  fio_address_details_screen_registered: 'Registered',
  fio_address_details_screen_expires: 'Expires',
  fio_address_details_screen_bundled_txs: 'Remaining bundled transactions',
  fio_address_details_screen_manage_account_settings: 'Reload and Transfer',
  title_no_bundled_txs: 'No Bundled Transactions',
  title_low_on_bundled_txs: 'Low on Bundled Transactions',
  fio_address_details_bundled_txs_out_soon:
    'You have spent almost all the bundled transactions of your FIO Crypto Handle. Tap to purchase more bundled transactions',
  fio_address_details_no_bundled_txs:
    'Your FIO Crypto Handle has no bundled transactions. Tap to purchase more bundled transactions',
  fio_address_details_connect_to_wallets:
    'Choose wallets to connect to your FIO Crypto Handle',
  fio_address_list_screen_button_register: 'Register New Handle',
  fio_address_list_domain_register: 'Register Custom Domain',
  fio_address_list_register_domain: 'Register New Domain',
  fio_get_fee_err_msg:
    'There was an issue getting the FIO fee. Please try again later.',
  fio_get_reg_info_err_msg:
    'There was an issue getting registration information.',
  fio_get_reg_info_domain_err_msg: 'Domain does not exist',
  fio_get_reg_info_already_sent_err_msg: 'Registration request is already sent',
  fio_register_address_err_msg:
    'There was an issue registering an address. Please try later.',
  fio_error_invalid_address: 'Invalid FIO address',
  fio_add_bundled_txs_err_msg:
    'There was an issue purchasing more bundled transactions. Please try again later.',
  fio_renew_err_msg:
    'There was an issue renewing your %s. Please try again later.',
  fio_action_fee_label: 'Operation Fee',
  fio_domain_is_public_label: 'Your FIO Domain is public now',
  fio_domain_is_private_label: 'Your FIO Domain is private now',
  fio_domain_details_expired_soon:
    'Your FIO Domain is about to expire.\nWould you like to renew it?',
  fio_domain_set_visibility_err:
    'There was an issue changing visibility of your domain. Please try again later.',
  transfer_fio_address_exception:
    'FIO Addresses with existing FIO Requests or FIO memos can not be transferred now.',
  fio_no_bundled_err_msg: 'Your FIO Address ran out of bundled transactions.',
  fio_no_bundled_non_fio_err_msg:
    'If you continue, metadata for this transaction will not be recorded.',
  fio_no_bundled_add_err_msg:
    'Please add bundled transactions to your FIO Address to continue.',
  fio_fee_exceeds_supplied_maximum_record_obt_data:
    'Failed to record OBT data.',
  fio_no_requests_label: 'No requests',
  fio_reject_request_title: 'FIO Request',
  fio_reject_request_message: 'Reject Request?',
  fio_reject_status: 'Rejected',
  fio_cancel_status: 'Cancelled',
  fio_date_label: 'Date',
  send_fio_request_error_addr_not_exist:
    'The provided FIO address does not exist',
  send_fio_request_error_memo_inline: 'Memo must be less than 64 characters',
  send_fio_request_error_memo_invalid_character: 'Invalid character in memo',
  fio_request_by_fio_address_error_no_address:
    'Before you can request funds using FIO, you must first register your own FIO Address. See side menu.',
  fio_request_amount: 'Amount:',
  fio_request_by_fio_address_error_invalid_amount_header: 'Invalid Amount',
  fio_request_by_fio_address_error_invalid_amount:
    'Please enter an amount before requesting with FIO',
  fio_request_error_header: 'Request Failed',
  fio_request_ok_body: 'Your request has been successfully sent',
  fio_request_add_bundled_txs_ok_text:
    'Bundled transactions have been successfully purchased',
  fio_request_renew_domain_ok_text: 'Your domain has been successfully renewed',
  fio_request_sent_details_to: 'Request sent to',
  fio_request_sent_details_from: 'Request sent from',
  fio_request_unknown_chain_code: 'Unknown chain code: %s',
  fio_get_requests_error: 'There was an issue fetching requests',
  fio_confirm_request_error: 'There was an issue during request send',
  fio_reject_request_error: 'There was an issue during request rejection',
  fio_confirm_request_header: 'Send FIO Request',
  fio_confirm_request_from: 'Send Request From',
  fio_confirm_request_to: 'Send Request To',
  fio_confirm_request_fio_title: 'Choose FIO Crypto Handle',
  fio_confirm_request_amount: 'Amount',
  fio_confirm_request_memo: 'Memo',
  fio_confirm_request_input_title_memo: 'Enter Request Memo',
  fio_confirm_request_error_from_same:
    'Select a FIO address that is different from your "Send Request To" address',
  fio_confirm_request_error_to_same:
    'Select a FIO address that is different from your "Send Request From" address',
  fio_cancel_request_message: 'Do you want to cancel the fio request?',
  fio_cancel_request_error: 'Cancel Request Failed',
  err_token_not_in_wallet_title: 'No %s Wallet',
  err_token_not_in_wallet_msg:
    'Your account does not have a %s wallet to pay this request',
  err_no_address_title: 'No FIO Address found.',
  err_address_not_linked_title:
    'Recipient address does not have a linked %s wallet',
  fio_connect_no_wallets: 'There are no wallets',
  fio_connect_checkbox_text:
    'I acknowledge that one address from each wallet will become public. These addresses will remain public even after wallets are disconnected.',
  fio_connect_wallets_err:
    'There was an issue during operation execution. Please try later.',
  fio_wallet_missing_for_fio_address:
    'Sys error. Cannot find FIO Wallet for FIO Address',
  fio_wallet_missing_for_fio_domain:
    'Sys error. Cannot find FIO Wallet for FIO Domain',
  fio_wallet_missing_for_fio_request:
    'Sys error. Cannot find FIO Wallet for FIO Request',
  fio_connect_wallets_success:
    'Wallets connected. Your FIO Address is now connected to your wallets and ready to use.',
  fio_disconnect_wallets_success: 'Wallets disconnected.',
  fio_select_address: 'Select FIO Address',
  fio_select_address_no_wallet_err:
    'There is no FIO wallet found for selected fio address',
  fio_sender_memo_label: 'FIO Memo',
  fio_sender_memo_placeholder: 'Your message.',
  fio_address_to_transfer: 'Address to Transfer',
  fio_domain_to_transfer: 'Domain to Transfer',
  fio_domain_transferred: 'Successfully transferred',
  fio_free_handle_complete: 'Successfully created your FIO handle',
  fio_free_web3_handle_title_m: 'Claim Your Web3 *Handle*',
  fio_free_handle_title: 'Get a FIO Handle',
  fio_free_web3_handle_message:
    'Give your account a universal Web3 handle powered by FIO to simplify sending and receiving transactions.',
  fio_free_handle_please_wait: 'Please wait for wallet creation to complete...',
  fio_register_handle_button: 'Register Handle',
  fio_register_handle_error:
    'There was an issue registering your handle. Please try again later.',
  fio_register_handle_taken_error_s: 'The handle %1$s has already been taken.',
  personalize_wallet_title: 'Personalize Your Wallet',
  get_started_button: 'Get Started',
  not_now_button: 'Not Now',
  scan_address_modal_title: 'Enter Recipient Public Address',
  scan_address_modal_title_1s: 'Enter Recipient %1$s or Public Address',
  enter_any_title: 'Enter any of the following:',
  enter_any_body:
    '1. Public address to send money to\n2. Private key to sweep\n3. Wallet Connect URI to connect to a dApp\n4. Edge Login URI to login to another device\n\nEdge will auto-detect the URI format and allow you to select an appropriate wallet',
  enter_any_input_hint: 'Enter any of the above',
  address_modal_default_header: 'Enter Address',
  open_url_err: 'Can not open this url - %s',
  // Unstoppable resolution error codes
  resolving: 'Resolving...',
  UnregisteredDomain: 'Domain %1$s is not registered',
  UnspecifiedResolver: 'Domain %1$s is not configured',
  UnsupportedDomain: 'Domain %1$s is not supported',
  UnspecifiedCurrency: 'Domain %1$s has no %2$s address attached to it',
  NamingServiceDown: '%3$s naming service is down at the moment',
  UnsupportedCurrency: '%2$s is not supported for %1%s',
  IncorrectResolverInterface: 'Unable to resolve domain %1$s',
  RecordNotFound: 'No %2%s record found for %1$s',
  invalid_character_error: 'Invalid input characters',

  update_header: 'Update Available',
  update_fresh_new_version:
    'A fresh new version of %1$s is now available. Please update to get our hot new features and fixes.',
  update_now: 'Update Now',
  update_later: "I'll do it later",

  price_alert: 'Price Alert',
  // Ethereum (ETH) is up +15% to $2,290 in the last hour.
  notification_hourly_price_change_up:
    '%1$s %2$s (%3$s) is up %4$s to %5$s in the last hour.',
  notification_hourly_price_change_down:
    '%1$s %2$s (%3$s) is down %4$s to %5$s in the last hour.',
  // Ethereum (ETH) is up +15% to $2,290 in the last 24 hours.
  notification_daily_price_change_up:
    '%1$s %2$s (%3$s) is up %4$s to %5$s in the last 24 hours.',
  notification_daily_price_change_down:
    '%1$s %2$s (%3$s) is down %4$s to %5$s in the last 24 hours.',
  price_change_notification: 'Price Notification',
  price_change_buy_sell_trade: 'Would you like to buy, sell, or exchange %1$s?',
  // Update notices
  plugins_unavailable_message_1s:
    'Some assets and exchanges are unavailable in this session: %1$s',
  update_notice_deprecate_electrum_servers_title: 'Blockbook Upgrade',
  update_notice_deprecate_electrum_servers_message: `%s no longer uses Electrum Servers. If you would like to continue to use CUSTOM NODES, please input Blockbook compatible addresses.\n\nNOTE: If you had custom nodes enabled, those wallets will not sync until corrected.`,

  error_boundary_title: 'Oops!',
  error_boundary_message_s:
    "We're sorry but something went wrong\n\n*** DO NOT UNINSTALL %1$s ***\n\nPlease force close the app and reopen to continue using %1$s.\n\nFor help on how to force close the app, tap below",
  error_boundary_message2:
    "If the problem persists, tap below to contact us, and we'll do our best to fix the problem.",
  error_boundary_help_button: 'Help Closing App',
  error_unexpected_title: 'Unexpected Error',
  error_kyc_required_s: 'KYC required: %s',
  error_generic_message:
    'An unexpected error occurred. Please check your network connection and try again later.',

  export_transaction_date_range: 'Date Range',
  export_transaction_export_type: 'Export Type',
  export_transaction_this_month: 'This Month',
  export_transaction_last_month: 'Last Month',
  string_start: 'Start',
  string_end: 'End',
  export_transaction_quickbooks_qbo: 'Quickbooks QBO',
  export_transaction_csv: 'CSV',
  export_transaction_bitwave_csv: 'Bitwave CSV',
  export_transaction_bitwave_accountid_modal_title: 'Bitwave Account ID',
  export_transaction_bitwave_accountid_modal_message:
    'Please enter the Bitwave account ID for this wallet',
  export_transaction_bitwave_accountid_modal_input_label: 'Account ID',
  export_transaction_bitwave_accountid_missing:
    'No Bitwave account ID, so the Bitwave CSV was skipped',
  export_transaction_settings_unreadable:
    'Your settings could not be read when you logged in, so this export would show the wrong units and the wrong fiat currency. No file was written. Log out and back in, then export again. If this keeps happening, please contact support.',
  export_transaction_nothing_exported_bitwave:
    'No file was exported: Bitwave needs an account ID, and no other format was selected.',
  export_transaction_rates_incomplete_2s:
    'Could not get exchange rates for %1$s of the %2$s transactions that needed one. Those rows show a zero fiat amount — export again later to fill them in.',
  string_export: 'Export',
  string_status: 'Status',
  string_fee: 'Fee',
  string_total_amount: 'Total Amount',
  string_total_amount_s: 'Total Amount: %s',
  string_expiration: 'Expiration',
  export_transaction_error: 'Start date should be earlier than the end date',
  export_transaction_export_error: 'No transactions in the date range chosen',
  string_all: 'All',
  string_allow: 'Allow',
  string_deny: 'Deny',
  string_wallet_balance: 'Wallet Balance',
  string_max_cap: 'MAX',
  string_warning: 'Warning', // Generic string. Same with wc_smartcontract_warning_title
  string_report_error: 'Report Error',
  string_report_sent: 'The report has been sent successfully.',
  string_show_error: 'Show Error',
  string_best_rate_badge_text: 'Best\nRate',

  step_prefix_s: 'Step %s:',
  scan_as_in_scan_barcode: 'Scan',
  enter_as_in_enter_address_with_keyboard: 'Enter',

  // Account deletion:
  delete_account_title: 'Delete Account',
  delete_account_body:
    'Deleting your %1$s account will make any funds in your wallets inaccessible. Any future funds that these wallets may receive will also be inaccessible.\n\nAccounts created with %1$s buy / sell partners will remain active. You will need to request deletion for any such accounts directly with the appropriate partners.\n\nIf this account has logged into any other devices, the private keys and information on those devices will remain accessible until the application has been deleted from those devices.\n\nDeletion of this account will make the username available to new accounts.\n\nIf you have any questions or concerns, please contact us at %2$s prior to deleting your account.',
  delete_account_verification_body:
    'To delete your account, please enter your username %1$s',
  delete_account_verification_error: 'Username does not match',
  delete_account_feedback: 'Account %s deleted',
  // Contacts Permission Modal
  contacts_permission_modal_title: 'Access to Contacts',
  contacts_permission_grant_access: 'Grant Contacts Access',
  contacts_permission_modal_body_1:
    '%1$s would like access to your contacts to provide easy tagging of your transactions with people from your address book.',
  contacts_permission_modal_body_2:
    'No contact information is shared with %1$s or any other entities. All information is encrypted and only seen by YOU.',
  contacts_permission_modal_body_3:
    'If you deny access, %1$s can still function to buy, sell, trade, and transact cryptocurrency.',
  contacts_permission_modal_enable_settings:
    'To use %1$s, please enable your %2$s permission.',
  contacts_permission_modal_enable_settings_mandatory:
    'To use %1$s, please enable your %2$s permission.',

  // Migrate Wallet
  migrate_label: 'Migrate',
  migrate_wallets_select_crypto_title: 'Choose Assets to Migrate',
  migrate_wallets_calculate_fee_title: 'Confirm Migration',
  migrate_wallets_title: 'Migrate Wallets',
  migrate_wallet_instructions_fragment: `Migrating assets to a new wallet incurs a network fee for each asset transferred. If you don't have enough funds, you can return and deselect tokens or tap the row for more options.`,
  migrate_wallet_old_fragment: ' (old)',
  migrate_wallet_new_fragment: ' (new)',
  migrate_unknown_error_fragment: 'Unknown error',
  migrate_wallets_modal_message: `The following wallets were found to be potentially impacted by a recent security incident:\n%1$s\nIt is highly recommended that you discontinue using these wallets and migrate the assets to a new wallet in your account. Would you like to use the automated Migrate Wallets feature to do so?`,
  migrate_wallet_tx_notes: 'Migrate funds to %1$s',
  migrate_wallet_below_minimum_balance_2s:
    'Migration would leave new wallet below minimum balance. At least %1$s %2$s is required.',

  // Wallet List Sort
  wallet_list_sort_title: 'Sort Wallets',
  wallet_list_sort_manual: 'Manual sort',
  wallet_list_sort_name: 'Sort by name',
  wallet_list_sort_currencyCode: 'Sort by currency code',
  wallet_list_sort_currencyName: 'Sort by currency name',
  wallet_list_sort_highest: 'Sort by highest value',
  wallet_list_sort_lowest: 'Sort by lowest value',

  // Select Fio Address
  select_fio_address_address_from: 'Send from FIO Crypto Handle',
  select_fio_address_address_memo: 'FIO Memo',
  select_fio_address_address_memo_error: 'FIO Memo Error',

  // Loan
  loan_action_add_collateral: 'Add Collateral',
  loan_action_close_loan: 'Close Loan',
  loan_action_program_running: 'Loan operations in progress, please wait.',
  loan_actions_title: 'Actions',
  loan_action_withdraw_collateral: 'Withdraw Collateral',
  loan_active_loans_title: 'Active Loans',
  loan_add_collateral: 'Add Collateral',
  loan_add_from: 'Add from %s',
  loan_amount_borrow: 'Amount to Borrow',
  loan_amount_exceeds_s_collateral:
    'Total loan value exceeds %1$s of total collateral value.',
  loan_amount_fees_exceeds_collateral:
    'Total collateral value plus fees exceeds wallet balance.',
  loan_available_equity: 'Available Equity',
  loan_borrow_details_title: 'Borrow Details',
  loan_borrow_more: 'Borrow More',
  loan_breakdown_title: 'Loan Breakdown',
  loan_close_swap_warning:
    "Closing your loan will liquidate some of the deposited collateral if you do not have enough balance to repay the remaining principal and interest on your loan. The remaining collateral will be deposited back to your wallet.\n\nLiquidation most likely will incur a higer capital cost, if remaining principal isn't repaid.",
  loan_close_loan_no_tx_needed_message: `There appears to be no principal to repay nor collateral to withdraw.\n\nNo transactions are required to close your account, however the account may re-appear after closing if there are pending on-chain transactions.`,
  loan_close_loan_title: 'Close Loan',
  loan_close_multiple_asset_error:
    'Closing loans with multiple debt assets and/or deposited collateral assets is not supported.\n\nPlease specify funding sources to repay loans with using Repay.',
  loan_close_insufficient_funds_4s:
    'An additional %1$s %2$s or a deposit of %3$s %4$s is required to close your loan.',
  loan_collateral_amount: 'Collateral Amount',
  loan_collateral_destination: 'Collateral Destination',
  loan_collateral_required: 'Collateral Amount Required',
  loan_collateral_source: 'Collateral Source',
  loan_collateral_value: 'Collateral Value',
  loan_create_confirmation_title: 'Loan Confirmation',
  loan_create_title: 'Borrow With Aave',
  loan_current_collateral: 'Current Collateral',
  loan_current_principal: 'Current Principal',
  loan_dashboard_title: 'Loan Dashboard',
  loan_debt_destination: 'Loan Destination',
  loan_deposited_collateral_s: 'Deposited %1$s Collateral',
  loan_details_title: 'Loan Details',
  loan_enter_s_amount_s: 'Enter %1$s Amount (%2$s)',
  fragment_error: 'Error',
  loan_estimate_fee: 'Estimated Fee',
  loan_exchange_rate: 'Exchange Rate',
  loan_failed_loan: 'Failed to load loan data',
  loan_fiat_value: 'Fiat Value',
  loan_fragment_deposit: 'Deposit',
  loan_fragment_loan: 'Loan',
  loan_fragment_repay: 'Payment',
  loan_fragment_withdraw: 'Withdrawal',
  loan_fund_source: 'Fund Source',
  loan_fund_destination: 'Fund Destination',
  loan_insufficient_funds_warning:
    'You must have %1$s and sufficient funds in associated %2$s wallet in order to proceed with the loan.',
  loan_interest_rate: 'Interest Rate',
  loan_loading_loans: 'Loading Loans...',
  loan_loan_amount_input_message_s:
    'Loan must be less than %1$s of your total collateral value',
  loan_loan_breakdown_title: 'Loan Breakdown',
  loan_loan_to_value_ratio: 'Loan to Value Ratio',
  loan_make_payment: 'Make Payment',
  loan_no_active_loans:
    'You have no active loans.\nCreate a loan and start earning with AAVE!',
  loan_new_loan: 'New Loan',
  loan_new_collateral: 'New Collateral',
  loan_new_principal: 'New Principal',
  loan_principal_value: 'Principal Value',
  loan_remaining_principal: 'Remaining Principal',
  loan_apr_s: 'APR: %1$s',
  loan_s_apr: '%1$s APR',
  loan_select_receiving_wallet: 'Please select a receiving wallet',
  loan_select_source_collateral: 'Please select a source of collateral',
  loan_withdraw_collateral: 'Withdraw Collateral',

  loan_notification_ltv_threshold_alert_title: 'Loan Liquidation Alert!',
  loan_notification_ltv_threshold_alert_message:
    'You loan is coming close to liquidation and requires your immediate attention!',

  loan_aave_fragment: 'AAVE',
  loan_status_cancel_txs: 'Cancel Transactions',
  loan_status_cancel_txs_modal_msg:
    "Canceling transactions will stop the current process, but cannot reverse the steps that have already been done. If you'd like to revert the actions, those steps will have to be taken manually.\n\nIf you have any questions, please contact us or email %1$s",
  loan_status_title: 'Loan Status',
  loan_status_failed_title: 'Failed to process actions',
  loan_welcome_6s:
    "Welcome to DeFi for Everyone!\n\nUse your %3$s without selling it! Utilize the %2$s DeFi protocol to easily post your %3$s as collateral and borrow USD at rates as low as 1.5%% APR. All without counterparty risk since neither %1$s nor any other company controls your loan collateral.\n\n%1$s simplifies the process by automatically converting and depositing your %3$s into %2$s and withdrawing up to 50%% of it's value in %4$s or even directly depositing into your bank account. Create a loan as little as $%5$s with just $%6$s of %3$s collateral.", // edge, aave, btc, usdc, minDebt, minCol

  // Send Scene
  send_scene_send_from_wallet: 'Send from Wallet',
  send_scene_send_to_address: 'Send to Address',
  stealth_send_toggle: 'Stealth Send',
  stealth_swap_toggle: 'Stealth Swap',
  stealth_info_1s:
    '%1$s routing helps obfuscate the on-chain link between sender and receiver wallets.',
  stealth_learn_more: 'Learn more',
  stealth_you_send: 'You send',
  stealth_recipient_gets: 'Recipient gets',
  stealth_recipient_receives: 'Recipient receives',
  stealth_recipient_network_1s: '%1$s Network',
  stealth_guaranteed: 'Guaranteed',
  stealth_estimated: 'Estimated',
  stealth_slide_send: 'Slide to send stealthily',
  stealth_quote_rate: 'Exchange Rate',
  stealth_quote_expires: 'Quote Expires',
  stealth_getting_quote: 'Getting quote...',
  stealth_route_unavailable_toast:
    'Stealth routing is not available for this pair right now. Stealth Send has been turned off.',
  stealth_route_unavailable_info:
    'Stealth routing is not available for this pair right now.',
  stealth_asset_unsupported_1s: 'Stealth routing is not available for %1$s.',
  stealth_self_private_unsupported_1s:
    'Stealth routing is not available when sending %1$s to itself.',
  stealth_below_private_minimum_1s:
    'Stealth routing needs at least %1$s. Enter a larger amount.',
  stealth_below_standard_minimum_1s:
    'The provider needs at least %1$s to route this send. Enter a larger amount.',
  stealth_fixed_to_unavailable_toast:
    'The provider cannot guarantee an exact receive amount for this pair. Your send amount is guaranteed instead.',
  stealth_zcash_transparent_payout_title: 'Transparent Zcash payout',
  stealth_zcash_transparent_payout_body:
    'Zcash payouts go to a transparent address at this time. The amount received is visible on the blockchain.',
  stealth_swap_send_warning_title: 'Swap before send',
  stealth_swap_send_warning_title_private: 'Stealth swap before send',
  stealth_swap_send_warning_body:
    'Your funds are swapped before they reach the recipient.',
  stealth_swap_send_warning_body_private:
    'Your funds are swapped over an obfuscated route before they reach the recipient.',
  transaction_may_take_longer:
    'This transaction may take longer than usual to complete.',
  stealth_swap_send_modal_title: 'This send uses a swap provider',
  stealth_swap_send_modal_message_kyc:
    'In rare cases, the provider or its exchange partners may hold a transaction for AML/KYC review and ask you to verify your identity. If you do not, the funds are returned to you.',
  stealth_swap_send_modal_message_recovery_1s:
    'A held or failed swap is resolved with the provider. %1$s cannot cancel, refund, or recover funds once they are sent.',
  stealth_swap_send_modal_message_2s:
    '%1$s reaches this recipient by swapping through %2$s. Your wallet pays the provider, and the provider pays the recipient.',
  stealth_swap_send_modal_message_timing:
    'The send is not complete until the provider forwards the funds. Expect it to take longer than a normal send.',
  stealth_detected_network_title: 'Which network is this address on?',
  stealth_detected_network_message:
    'This address belongs to another network. Choose the network the recipient is on and Edge will convert your %1$s for them.',
  send_scene_error_title: 'Error:',
  send_scene_metadata_name_title: 'Payee',
  send_make_spend_xrp_dest_tag_length_error:
    'XRP Destination Tag must be 10 characters or less',
  send_make_spend_xrp_dest_tag_limit_error:
    'XRP Destination Tag is above its maximum limit',
  send_make_spend_xrp_dest_tag_format_error:
    'Please enter a valid Destination Tag',
  send_add_another_address: 'Add Another Address',
  send_scan_modal_text_modal_title_s: 'Enter %1$s Address',
  send_scan_modal_text_modal_message_s:
    'Enter a %1$s public address or payment protocol URL to send funds to',
  send_scan_modal_text_modal_hint: 'Public Address',
  send_address_expire_title: 'Payment Address Expiration Time',
  send_address_expired_error_message: 'Payment Address Expired',
  send_funds_not_spendable_error_message:
    'These funds are not spendable yet. Wait for the wallet to finish syncing, then try again.',

  // Request Scene
  request_balance: 'You have %s',

  // Crypto Exchange Scene
  exchange_same_address_upgrade: 'Asset Upgrade',
  exchange_generic_error_title: 'Exchange Error',
  exchange_insufficient_funds_title: 'Insufficient Funds',
  exchange_insufficient_funds_message:
    'Entered amount plus fees exceeds wallet balance.',
  exchange_insufficient_funds_below_balance:
    'Wallet balance is below the amount entered.',
  exchange_pending_funds_error:
    'Cannot send transaction while wallet contains a pending transaction. Please wait for transaction to fully confirm.',
  exchange_select_sending_wallet: 'Please select a wallet to swap from',
  exchange_select_receiving_wallet: 'Please select a wallet to swap to',
  exchange_title_receiving: 'I want',
  exchange_title_sending: 'I have',

  // WalletConnect Scenes/Modals
  wc_walletconnect_title: 'WalletConnect',
  wc_walletconnect_subtitle: 'Connect your wallet to make transactions.',
  wc_walletconnect_new_connection_button: 'New Connection',
  wc_walletconnect_active_connections: 'Active Connections',
  wc_details_disconnect_button: 'Disconnect',
  wc_details_connected_wallet: 'Connected Wallet',
  wc_dapp_disconnected: '%s disconnected',
  wc_confirm_connect_button: 'Connect',
  wc_confirm_title: 'Confirm Connection',
  wc_confirm_subtitle: '%s wants to connect your wallet.',
  wc_confirm_body_title: 'Allow %s to:',
  wc_confirm_body:
    'View your wallet address\nRequest approval for transactions',
  wc_confirm_select_wallet: 'Select wallet to connect with',
  wc_confirm_return_to_browser: 'You may now return to browser',
  wc_smartcontract_title: 'Smart Contract Call',
  wc_smartcontract_warning_title: 'Warning',
  wc_smartcontract_warning_point_funds:
    'Approving this request may move funds or grant permissions',
  wc_smartcontract_warning_point_trust:
    'Only continue if you trust this application and expected this request',
  wc_smartcontract_insufficient_text:
    "You don't have enough %s to cover network fees.",
  wc_smartcontract_wallet: 'Wallet',
  wc_smartcontract_dapp: 'DApp',
  wc_smartcontract_network_fee: 'Network Fee',
  wc_smartcontract_max_total: 'Max Total',
  wc_smartcontract_confirmed: 'Smart Contract Call confirmed',
  wc_scan_modal_text_modal_title: 'Enter Wallet Connect URI',
  wc_scan_modal_text_modal_hint: 'Wallet Connect URI',
  wc_unsupported_version: 'Unsupported WalletConnect version',
  wc_no_wallets_dapp_requirements: 'No wallets meet dapp requirements',
  wc_sign_message_title: 'Signature Request',
  wc_sign_message_warning_text:
    'Signing proves you control this address. It moves no funds, but only approve it for an application you trust.',
  wc_sign_message_address: 'Address',
  wc_sign_message_message: 'Message',
  wc_sign_message_approve_button: 'Sign',
  wc_sign_message_reject_button: 'Reject',
  wc_sign_message_confirmed: 'Signature sent',

  // New Token TermsAgreement Modal
  token_agreement_modal_title: '%s Needed to Send Tokens',
  token_agreement_modal_message:
    '%1$s is required to pay the mining fees when sending tokens. The associated %1$s wallet must contain a sufficient amount of funds.\n\nIf you do not have %1$s, you can acquire it within %2$s using the Buy or Exchange function.',

  // Generic TermsAgreement Modal
  confirm_continue_modal_body: 'Please confirm your understanding below:',
  confirm_continue_modal_button_text: 'I understand and agree to the terms',

  // Gateway Warning Modal
  gateway_agreement_modal_title: '%s Gateway Address Detected',
  gateway_agreement_modal_body:
    'This address is only valid for 24 hours and can only be used once.\n\nDo not send funds after the address has expired and/or send multiple transactions to this address.',

  // Fund Account Modal
  fund_account_modal_title: 'Fund Your Account',
  fund_account_modal_buy_body:
    'Purchase crypto using your bank account, credit card, Apple Pay, and more.',
  fund_account_modal_receive_title: 'Receive Crypto',
  fund_account_modal_receive_body_1s:
    'Transfer crypto from another wallet into %1$s',
  fund_account_modal_receive_message:
    'Scan QR code with an external wallet or copy the address by tapping the word "Copy" and paste the address into an external wallet.',

  // Util
  util_s_and_s: '%1$s and %2$s',
  util_truncate_delimeter: '...',

  // Stake
  earn_search: 'Search Earning Pools',
  stake_estimated_return: 'Estimated Return: %s',
  stake_estimated_apr_s: '%s Estimated APR',
  stake_stake_1s: 'Stake: %1$s',
  stake_staked_1s: 'Staked: %1$s',
  stake_earn_1s: 'Earn: %1$s',
  stake_earning_1s: 'Earning: %1$s',

  stake_apy_1s: '%1$s APY',
  stake_stable_apy: 'Stable APY',
  stake_variable_apy: 'Variable APY',

  stake_s_staked: '%s Staked',
  stake_s_earned: '%s Earned',
  stake_s_unstaked: '%s Unstaked',
  stake_lock_message: 'locked until %s',
  stake_select_options: 'Select staking options:',
  stake_claim_rewards: 'Claim Rewards',
  stake_unstake_claim: 'Unstake and Claim Rewards',
  stake_unstake: 'Unstake',
  stake_x_to_earn_y: 'Stake %1$s to earn %2$s',
  stake_stable_yield: '(Stable APY)',
  stake_variable_yield: '(Variable APY)',
  stake_amount_s_stake: 'Amount of %s to Stake',
  stake_amount_claim: 'Amount of Reward to Claim',
  stake_amount_s_unstake: 'Amount of %s to Unstake',
  stake_change_stake_success: 'Funds successfully staked',
  stake_change_unstake_success: 'Funds successfully unstaked',
  stake_change_claim_success: 'Claim transactions sent successfully',
  stake_reclaim_1s: 'Reclaim %1$s',
  stake_amount_reclaim_1s: 'Amount of %1$s to Reclaim',
  stake_reclaimable_1s: '%1$s Pending Reclaim',
  stake_change_reclaim_success: 'Reclaim transaction sent successfully',
  stake_disabled_slider: 'Enter Amount',
  stake_warning_multiple_transactions:
    'Staking requires multiple transactions to confirm and may take 20 seconds or more to complete',
  stake_warning_stake:
    'Staking funds will block you from claiming rewards for 16 hours and withdrawing your staked funds for 36 hours.\n\nEvery interaction (stake, unstake, claim rewards) will reset both timers.',
  stake_warning_claim:
    'Claiming rewards will block you from withdrawing your staked funds for 36 hours.\n\nTo claim rewards AND unstake any staked funds, choose "Claim Rewards and Unstake" instead.',
  stake_warning_unstake:
    'Unstaking a partial amount will block you from unstaking more funds for 36 hours.',
  stake_warning_velodrome_aero_upgrade:
    'Velodrome rewards ended with the Aero upgrade, and this pool no longer accepts new deposits. Unstake to withdraw your funds.',
  stake_modal_modify_stake_title: 'Stake from %s',
  stake_modal_modify_unstake_title: 'Unstake from %s',
  stake_error_insufficient_s: 'Insufficient %s',
  stake_error_insufficient_funds_unstake_s:
    'This wallet needs a %s balance to cover the network fee for unstaking.',
  stake_error_stake_below_minimum: 'Stake amount below minimum',
  stake_error_unstake_below_minimum: 'Unstake amount below minimum',
  state_error_pool_full_s:
    'The %1$s asset pool is currency full. Please try again later.',
  stake_estimated_staking_fee: 'Estimated Staking Fee',
  stake_estimated_unstaking_fee: 'Estimated Unstaking Fee',
  stake_staking_fee_message:
    'The specified Staking Fee will be deducted from the amount deposited reducing the amount staked.',
  stake_unstaking_fee_message:
    'The specified Unstaking Fee will be deducted from the amount withdrawn reducing the amount received.',
  stake_future_unstaking_fee: 'Future Unstake Fee Estimate',
  stake_future_unstaking_fee_message:
    'When you unstake these funds, you will incur the estimated unstake fee specified. This amount is only an estimate and is based on the funds currently staked in the pool. The actual fees incurred may be different at the time you unstake.',
  stake_break_even_time: 'Time to Break Even from Fees',
  stake_break_even_time_message:
    'Based on the total fees incurred to stake and unstake your requested amount, this is the estimated amount of time you need to keep funds staked to earn enough rewards to pay for the fees incurred. This time frame is only an estimate as is subject to change based on change in rewards APY and the total amount of funds in the staking pool.',
  stake_break_even_days_s: '%1$s days',
  stake_break_even_days_months_s: '%1$s days (%2$s months)',
  stake_earn_button_label: 'Earn',
  stake_unable_to_query_locked:
    'Unable to query locked balance. Please try again later.',
  stake_liquid_staking_warning_title: 'Liquid Staking Pool Notice',
  stake_liquid_staking_warning_header: `This is a liquid-staking pool, meaning the entire wallet's balance is either staked/unstaked in the pool. Wallet funds will remain liquid (transferable), however all current and future funds will be exposed to the risks and rewards of the staking pool while staked.`,

  // Tron resource staking
  stake_resource_display_name: 'TRON Resources',
  stake_resource_display_name_v2: 'TRON Resources v2',
  stake_resource_bandwidth: 'Bandwidth',
  stake_resource_energy: 'Energy',

  // Thorchain savers
  stake_tc_unavailable: 'Thorchain Savers Unavailable',
  stake_tc_unavailable_message:
    'Deposits and withdrawals for Thorchain Savers are paused for up to 90 days.',

  fiat_plugin_select_asset_to_purchase: 'Select Asset to Purchase',
  fiat_plugin_select_asset_to_sell: 'Select Asset to Sell',
  fiat_plugin_sell_network_fee: 'Sell Network Fee',
  fiat_plugin_amount_currencycode: 'Amount %s',
  fiat_plugin_buy_amount_over_limit: 'Max purchase amount is %s',
  fiat_plugin_buy_amount_over_undef_limit: 'Purchase amount is over maximum',
  fiat_plugin_buy_amount_under_limit: 'Minimum purchase amount is %s',
  fiat_plugin_buy_amount_under_undef_limit: 'Purchase amount is under minimum',
  fiat_plugin_sell_amount_over_limit: 'Max sell amount is %s',
  fiat_plugin_sell_amount_over_undef_limit: 'Sell amount is over maximum',
  fiat_plugin_sell_amount_under_limit: 'Minimum sell amount is %s',
  fiat_plugin_sell_amount_under_undef_limit: 'Sell amount is under minimum',
  fiat_plugin_asset_unsupported: 'Asset Unsupported',
  fiat_plugin_payment_unsupported: 'Payment Method Unsupported',
  fiat_plugin_buy_fiat_unsupported_2s: '%1$s does not support buying with %2$s',
  fiat_plugin_sell_fiat_unsupported_2s:
    '%1$s does not support selling with %2$s',
  fiat_plugin_buy_region_restricted: 'Region restricted from purchasing %s',
  fiat_plugin_buy_no_quote: 'Unable to get purchase quote',
  fiat_plugin_sell_region_restricted: 'Region restricted from selling %s',
  fiat_plugin_sell_no_quote: 'Unable to get sell quote',
  fiat_plugin_no_provider_1s:
    'There is currently no provider available in your region that supports %1$s. Please try again later or select another payment method.',
  fiat_plugin_fetching_assets: 'Fetching supported assets',
  fiat_plugin_sell_cancelled: 'Sell order cancelled',
  fiat_plugin_finalizing_quote:
    'Finalizing your exchange quote. Please wait as this may take up to a minute',
  fiat_plugin_buy_cancelled: 'Buy order cancelled',
  fiat_plugin_buy_complete_title: 'Buy Order Complete',
  fiat_plugin_buy_complete_message_s:
    'Your buy order of %1$s %2$s with %3$s %4$s has been completed.',
  fiat_plugin_buy_complete_message_2_hour_s:
    'Please allow up to %1$s hour for the funds to appear in your wallet.',
  fiat_plugin_buy_complete_message_2_hours_s:
    'Please allow up to %1$s hours for the funds to appear in your wallet.',
  fiat_plugin_buy_failed_try_again: 'Buy order failed. Please try again',
  fiat_plugin_buy_unknown_status:
    'Unknown order status upon completion. Please contact support for assistence.',
  fiat_plugin_sell_complete_title: 'Sell Order Complete',
  fiat_plugin_sell_complete_message_s:
    'Your sell order of %1$s %2$s for %3$s %4$s has been completed.',
  fiat_plugin_sell_complete_message_2_hour_s:
    'Please allow up to %1$s hour for the funds to appear in your account.',
  fiat_plugin_sell_complete_message_2_hours_s:
    'Please allow up to %1$s hours for the funds to appear in your account.',
  fiat_plugin_sell_complete_message_3:
    'A confirmation email has been sent to your registered email address.',
  fiat_plugin_sell_failed_try_again: 'Sell order failed. Please try again.',
  fiat_plugin_sell_failed_to_send_try_again:
    'Failed to send funds for sell transaction. Please try again.',
  fiat_plugin_wallet_login_failed_1s:
    'Failed to connect your wallet to %1$s. Please try again.',
  fiat_plugin_cannot_continue_camera_permission:
    'Cannot continue. Camera permission needed for ID verifications',
  fiat_plugin_purchase_limit_error_2s:
    'Please create a full account to increase the purchase limit above %1$s %2$s',
  fiat_plugin_max_buy_quote_error: 'Provider cannot create max buy quote',
  fiat_plugin_max_sell_quote_error: 'Provider cannot create max sell quote',
  fiat_plugin_max_sell_quote_error_1s: 'Cannot create max sell quote for %1$s',
  fiat_plugin_no_buy_providers:
    'Unable to find any available providers for the selected payment method. This may be due to a poor network connection or lack of support in your region. Please try again later or select a different payment method.',
  fiat_plugin_no_sell_providers:
    'Unable to find any available providers supporting sell of your current assets. This may be due to a poor network connection or lack of support in your region. Please try again later or select a different payment method.',

  // Wallet List Modal
  select_recv_wallet: 'Select Receiving Wallet',
  select_src_wallet: 'Select Source Wallet',
  deposit_to_bank: 'Deposit to Bank',
  your_wallets: 'Your Wallets',
  pause_wallet_toast:
    'This wallet will no longer synchronize with the blockchain and will not detect new transactions or balance changes',
  unpause_wallet_toast:
    'This wallet will now synchronize with the blockchain and detect new transactions and balance changes.',

  // #region CoinRanking

  coin_rank_price: 'Price',
  coin_rank_rank: 'Rank',
  coin_rank_title_market_cap: 'Market Cap',
  coin_rank_title_hours_1: 'Price % Change (hour)',
  coin_rank_title_hours_24: 'Price % Change (day)',
  coin_rank_title_days_7: 'Price % Change (week)',
  coin_rank_title_days_30: 'Price % Change (month)',
  coin_rank_title_year_1: 'Price % Change (year)',
  coin_rank_title_volume_24h: '24h Volume',
  coin_rank_title_high_24h: '24h High',
  coin_rank_title_low_24h: '24h Low',
  coin_rank_title_price_change_24h: 'Price Change (24h)',
  coin_rank_title_market_cap_change_24h: 'Market Cap Change (24h)',
  coin_rank_title_circulating_supply: 'Circulating Supply',
  coin_rank_title_total_supply: 'Total Supply',
  coin_rank_title_max_supply: 'Max Supply',
  coin_rank_title_all_time_high: 'All Time High',
  coin_rank_title_all_time_low: 'All Time Low',
  coin_rank_market_cap_abbreviation: 'MCap',
  coin_rank_volume_24hr_abbreviation: 'Vol 24h',
  coin_rank_hour: '1H',
  coin_rank_day: '24H',
  coin_rank_week: '7D',
  coin_rank_month: '30D',
  coin_rank_year: '1Y',
  coin_rank_see_more: 'See More',
  coin_rank_currency_rates_warning_title: 'Currency Rates',
  coin_rank_currency_rates_warning_message_2s: `The rates shown are quoted in %1$s as a fallback. Market data for your default currency setting (%2$s) is not supported.`,

  // #endregion CoinRanking

  // #region GuiPlugins

  form_field_mailing_address_title: 'Mailing Address',
  form_field_personal_information_title: 'Personal Information',
  form_field_title_account_owner: 'Account Owner',
  form_field_title_address_city: 'City',
  form_field_title_address_country: 'Country',
  form_field_title_street_name: 'Street Name',
  form_field_title_address_line_1: 'Address Line 1',
  form_field_title_address_line_2: 'Address Line 2 (optional)',
  form_field_title_apt_unit_number: 'Apt/Unit # (optional)',
  form_field_title_address_state_province_region: 'State/Province/Region',
  form_field_title_address_zip_postal_code: 'Zip/Postal Code',
  form_field_title_email_address: 'Email Address',
  form_field_title_first_name: 'First Name',
  form_field_title_last_name: 'Last Name',
  form_field_title_iban: 'IBAN',
  form_field_title_swift_bic: 'SWIFT/BIC',
  form_field_title_phone: 'Phone Number',
  form_field_title_date_of_birth: 'Date of Birth (YYYY-MM-DD)',
  form_field_title_ssn: 'SSN',
  form_field_error_invalid_phone: 'Please enter a valid phone number',
  form_field_error_invalid_dob: 'Please enter a valid date (YYYY-MM-DD)',
  form_field_error_invalid_ssn: 'Please enter a valid SSN (XXX-XX-XXXX)',

  bank_info_title: 'Bank Info',
  home_address_title: 'Home Address',
  input_output_currency: 'Currency',
  n_a: 'N/A',
  payment_details: 'Payment Details',
  buy_sell_quote_input_title: 'Input',
  buy_sell_quote_output_title: 'Output',
  bank_transfer_reference: 'Reference',
  sepa_form_title: 'Enter Bank Info',
  sepa_transfer_prompt_s:
    'Your order %1$s has been submitted!\n\nPlease save the order details below for your records and instruct your bank to make the payment with the information in the Payment Details section.',

  otc_enter_contact_to_buy:
    'Please enter your contact information to be reached by one of our exchange partners to coordinate an OTC (Over the Counter) purchase.',
  otc_enter_contact_to_sell:
    'Please enter your contact information to be reached by one of our exchange partners to coordinate an OTC (Over the Counter) sale.',
  otc_confirmation_title: 'Request Sent',
  otc_confirmation_message:
    'Thank you! You will be contacted in the next 24 hours to complete your request.',
  otc_email_error_message_1s:
    'There was an error opening your email app. Please email %1$s directly to facilitate this transaction.',
  otc_wire_required_message:
    'OTC transactions are done through bank wire transfers. Can your bank send wire transfers?',

  // #endregion GuiPlugins

  // #region Gift Cards

  gift_card_branded: 'EdgeSpend',
  gift_card: 'Gift Cards',
  gift_card_list_no_cards: 'No Gift Cards',
  gift_card_list_purchase_new_button: 'Purchase New',
  title_gift_card_market: 'Gift Card Marketplace',
  title_gift_card_select: 'Select Gift Cards',
  title_gift_card_purchase: 'Purchase Gift Card',
  search_gift_cards: 'Search Gift Cards',
  gift_card_select_amount: 'Select Amount',
  gift_card_enter_amount: 'Enter Amount',
  gift_card_minimum: 'Minimum',
  gift_card_maximum: 'Maximum',
  gift_card_selected_amount: 'Selected Amount',
  gift_card_fixed_amounts: 'Fixed Amounts',
  gift_card_pay_from_wallet: 'Pay From Wallet',
  gift_card_brand: 'Brand',
  gift_card_label: 'Gift Card',
  gift_card_pay_amount: 'Pay Amount',
  gift_card_purchase_success: 'Gift card purchase submitted!',
  gift_card_redeem: 'Redeem',
  gift_card_code_copied: 'Security code copied to clipboard',
  gift_card_recipient_name: 'Phaze Gift Card',
  gift_card_redeem_visit: 'Visit redemption page',
  gift_card_go_to_transaction: 'Go to Transaction',
  gift_card_mark_as_redeemed: 'Mark as Redeemed',
  gift_card_mark_redeemed_prompt: 'Mark gift card as redeemed?',
  gift_card_security_code: 'Security Code',
  gift_card_how_it_works: 'How it Works',
  gift_card_how_it_works_body:
    'Purchase your card with crypto and receive a redemption code upon completion. The redemption code can be found in the transaction details where you can copy and paste the code for use.',
  gift_card_terms_and_conditions: 'Terms and Conditions',
  gift_card_terms_and_conditions_body:
    'By purchasing a gift card, you are agreeing to the terms and conditions that apply. {{link}}Read the terms and conditions here.{{/link}}',
  gift_card_slider_terms:
    'By sliding to confirm, you are agreeing to the {{link}}gift card terms and conditions{{/link}}.',
  gift_card_more_options: 'Browse more gift cards',
  gift_card_no_payment_address:
    'Order created but no payment address was returned. Please try again.',
  gift_card_network_error:
    'Unable to load gift cards. Please check your network connection.',
  gift_card_service_error:
    'Gift card service is temporarily unavailable. Please try again later.',
  gift_card_providers_unavailable:
    'Gift cards are temporarily unavailable. Please check back later.',
  gift_card_refresh_error:
    'Unable to refresh. Card information may not be up to date.',
  gift_card_refresh_service_error:
    'Gift card service unavailable. Card information may not be up to date.',
  gift_card_minimum_warning_title: 'Below Minimum',
  gift_card_minimum_warning_header_1s:
    'The selected amount is below the minimum for %1$s.',
  gift_card_minimum_warning_footer_1s:
    'Please select a different payment method or increase your purchase amount to at least %1$s.',
  gift_card_minimum_warning_generic:
    'The selected amount is too small for this cryptocurrency. Please select a different payment method or increase your purchase amount.',
  gift_card_redeemed_cards: 'Redeemed Cards',
  gift_card_unmark_as_redeemed: 'Unmark as Redeemed',
  gift_card_active_cards: 'Active Cards',
  gift_card_confirming: 'Awaiting Payment Confirmations...',
  gift_card_failed: 'Failed',
  gift_card_get_help: 'Get Help',
  gift_card_account_info_title: 'Gift Card Account Information',
  gift_card_account_info_body:
    'The information below is your customer credentials used with our Phaze gift card provider. Share this with our support team to troubleshoot gift card purchases.',
  gift_card_account_info_reveal_button: 'View Phaze Account Info',
  gift_card_account_info_warning:
    'Anyone with access to this information may be able to redeem your unredeemed gift cards. Do not share this publicly.',
  gift_card_account_info_email: 'Account Email',
  gift_card_account_info_rotated:
    'A new identity has been created for future purchases.',
  gift_card_account_info_user_id: 'Phaze User ID',
  gift_card_pending: 'Pending Delivery, Please Wait...',
  gift_card_pending_toast:
    'Your gift card is being delivered. Please wait for a few minutes for it to arrive.',
  gift_card_order_id_label: 'Order ID',
  gift_card_product_id_label: 'Product ID',
  gift_card_quote_id_label: 'Quote ID',
  gift_card_quote_id_label_1s: 'QuoteID: %1$s',
  gift_card_quote_expired_toast: 'Your quote has expired. Please try again.',
  gift_card_product_unavailable_title: 'Temporarily Unavailable',
  gift_card_product_unavailable_warning:
    'Card is temporarily unavailable. Please select another card from this brand or try again later.',
  gift_card_no_supported_assets:
    'No supported payment methods available. Please try again later.',

  // #endregion

  // #region Countdown Duration
  // Used for countdown timers (e.g., quote expiration)
  countdown_hours: '>%sh',
  countdown_minutes_seconds: '%sm %ss',
  countdown_seconds: '%ss',

  // #endregion

  // #region Light Account

  backup_account: 'Back Up Account',
  backup_delete_confirm_message:
    'Are you sure you want to delete this account without backing up first? You will NOT be able to recover wallets and transactions for this account!',
  backup_info_message:
    'Create a username and password to create a full account and secure your funds. No personal information is required',
  backup_dismiss_button: 'Continue with Guest Account',
  backup_warning_message: 'Without a backup, you risk losing your funds!',
  backup_web3_handle_warning_message:
    'Without a backup, you risk losing your web3 handle!',
  tap_to_learn_more: 'Tap to learn more.',
  backup_for_transfer_message:
    'To buy, sell, and receive funds, please create a full account. %1$s full accounts require no personal information and use a familiar username and password method that will safeguard your assets and help prevent loss of funds.\n\nNever share your username and password, and store your credentials securely!',

  backup_notification_title: 'Create Username & Password',
  backup_notification_body:
    'Funds will be lost if your device is lost or %1$s is uninstalled.',

  // Backup Message Variants
  backup_title: 'Create Full Account',
  backup_message: 'Create a username and password to continue.',
  backup_message_subtext:
    'Creating a full account ensures you can safely recover your funds in the event that you lose access to your device.',

  no_access_disclaimer_1s:
    '%1$s has zero access to user funds and does not see or store any private keys or personal information.',

  // #endregion Light Account

  // Buttons
  learn_more: 'Learn More',
  dismiss: 'Dismiss',

  // #region Notifications

  notif_tokens_detected_title: 'Tokens Detected',
  notif_tokens_detected_on_wallet_name_1s: `New tokens were detected and enabled on %1$s. Tap to review.`,
  notif_tokens_detected_on_address_1s:
    'New tokens were detected and enabled on a %1$s address. Tap to review.',
  notif_otp_message:
    'Enable Two-Factor Authentication (2FA) to prevent unauthorized access.',
  notif_ip_validation_enabled_title: 'IP Validation Protection',
  notif_ip_validation_enabled_body_1s:
    '%1$s prevents logins from unrecognized IP addresses. Tap to learn more.',

  // #endregion Notifications

  // #region Survey Modal

  survey_discover_title_1s: 'How Did You Discover %1$s?',
  survey_discover_subtitle:
    'This survey is anonymous and your response will not be tied to your account.',
  survey_opt_social: 'Social Media',
  survey_opt_search_engine: 'Search Engine',
  survey_opt_x_twitter: 'X/Twitter',
  survey_opt_in_person_event: 'In-person Event',
  survey_opt_personal_referral: 'Personal Referral',
  survey_opt_article: 'Article',
  survey_opt_ad: 'Advertisement',
  survey_opt_app_store: 'App Store',
  survey_opt_BTCTKVR_magazine: 'BTCTKVR Magazine',
  survey_opt_submit: 'Submit',
  survey_opt_dismiss: 'Dismiss',
  survey_opt_other_specify: 'Other (Specify)',
  specify_placeholder: 'Specify',

  // #endregion Survey Modal

  // #region Transfer Modal

  transfer_from_bank_title: 'From Bank/Cash',
  transfer_from_wallet_title: 'From Another Wallet/Exchange',
  transfer_to_bank_title: 'To Bank/Cash',
  transfer_to_another_wallet_title: 'To Another Wallet/Exchange',
  transfer_to_from_bank_title_1s: 'To %1$s From Bank/Cash',
  select_receive_asset: 'Select Asset to Receive',

  // #endregion Transfer Modal

  // #region Home

  buy_crypto: 'Buy Crypto',
  buy_crypto_footer: 'Bank or cash to crypto',
  see_all: 'See All',
  sell_crypto: 'Sell Crypto',
  sell_crypto_footer: 'Crypto to bank or cash',

  // RampSelectOptionScene
  buy_cryptocurrency_scene_title: 'Buy Cryptocurrency',
  trade_option_buy_title: 'Buy Cryptocurrency',
  trade_option_sell_title: 'Sell Cryptocurrency',
  trade_option_select_payment_method: 'Select Payment Method',
  trade_option_choose_provider: 'Choose Provider',
  trade_option_no_quotes_title: 'No quotes available',
  trade_option_no_quotes_body:
    'Please try again later. No providers are currently available.',
  trade_option_total_label: 'Total',
  trade_option_settlement_label: 'Settlement',
  trade_option_powered_by_label: 'Powered By:',
  trade_option_best_rate_label: 'BEST\nRATE',
  trade_option_provider_failed_s: '%s Failed',
  trade_option_invalid_quote_zero_crypto: 'Invalid quote: zero crypto amount',
  swap_crypto: 'Swap Crypto',
  swap_crypto_footer: 'Crypto to another crypto',
  spend_crypto: 'Spend Crypto',
  spend_crypto_footer:
    'Spend crypto to buy gift cards for 100s of stores and restaurants',
  spend_crypto_gift_cards_footer:
    'Buy gift cards privately with no KYC from thousands of merchants!',
  fio_web3: 'Web3 Handle',
  fio_web3_footer: 'Manage your handles and domains',
  title_home: 'Home',
  edgeucation_articles: 'Edge-ucation Articles',
  edgeucation_videos: 'Edge-ucation Videos',
  view_assets: 'View Assets',
  title_support: 'Need Support?',
  body_support: 'Contact our team of experts to troubleshoot your crypto needs',
  button_support: 'Contact Support',

  // #endregion Home

  // Payment types
  ach_bank_transfer: 'ACH Bank Transfer',
  apple_pay: 'Apple Pay',
  bancomat_pay: 'BANCOMAT Pay',
  bancontact: 'Bancontact',
  bank_transfer: 'Bank Transfer',
  belfius: 'Belfius',
  blik: 'BLIK',
  in_person_cash_and_debit_card: 'In-person Cash and Debit Card',
  cash_app_pay: 'Cash App Pay',
  colombia_bank_transfer: 'Colombia Bank Transfer',
  credit_and_debit_card: 'Credit and Debit Card',
  debit_card: 'Debit Card',
  direct_to_bank: 'Direct to Bank',
  eps: 'eps',
  faster_payments: 'Faster Payments',
  google_pay: 'Google Pay',
  instant_ach_bank_transfer: 'Instant ACH Bank Transfer',
  ideal: 'iDEAL',
  interac_e_transfer: 'Interac e-Transfer',
  klarna: 'Klarna',
  mb_way: 'MB WAY',
  mexico_bank_transfer: 'Mexico Bank Transfer',
  multibanco: 'MULTIBANCO',
  neteller: 'Neteller',
  payid: 'PayID',
  paypal: 'PayPal',
  pix: 'PIX',
  pse_payment: 'PSE Payment',
  revolut: 'Revolut',
  sepa_bank_transfer: 'SEPA Bank Transfer',
  skrill: 'Skrill',
  spei_bank_transfer: 'SPEI Bank Transfer',
  swish: 'Swish',
  turkish_bank_transfer: 'Turkish Bank Transfer',
  venmo: 'Venmo',
  vietqr: 'VietQR',
  bank_wire_transfer: 'Bank Wire Transfer',

  // #region UK Compliance

  uk_deposit_parent_crypto_modal_message_no_exchange_2s:
    '%1$s%2$s is required to send this transaction. Please deposit %2$s and try again.',
  uk_deposit_parent_crypto_modal_message_no_exchange_3s:
    '%1$s%2$s (on %3$s) is required to send this transaction. Please deposit %2$s and try again.',
  uk_token_agreement_modal_message:
    '%1$s is required to pay the mining fees when sending tokens. The associated %1$s wallet must contain a sufficient amount of funds.\n\nIf you do not have %1$s, you can acquire it within %2$s using the Exchange function.',

  // #endregion UK Compliance

  redacted_placeholder: '●●●●',
  insufficient_funds_2s: 'Insufficient %1$s (%2$s).',
  unexpected_pending_transactions_error:
    'Cannot send transaction while wallet contains a pending transaction. Please wait for transaction to confirm.',
  pending_transaction_modal_title: 'Pending Transaction',
  pending_transaction_modal_message:
    'You have a pending transaction which is preventing another send. If it appears in a block explorer, you may wait for it to confirm or accelerate it. If it is not found after a few minutes, resync the wallet.',
  pending_transaction_modal_go_to_transaction: 'Go to Transaction',
  pending_transactions_confirmed:
    'Pending transactions confirmed, you may proceed with your transaction.',
  split_from_1s: 'Split from %1$s',
  split_description: 'This action creates wallets from pre-existing wallets.',
  split_description_evm:
    'EVM-compatible networks share the same keys and public address. Splitting sets up a wallet to access and manage funds on another network using your existing address.',
  split_description_utxo:
    'Blockchain forks create coins on a new chain using your existing keys. Splitting sets up a wallet to access and manage those coins.',
  add_custom_token: 'Add Custom Token',
  choose_custom_token_wallet: 'Select Wallet for Custom Token',
  notifications_pinned: 'Pinned',
  notifications_recent: 'Recent',
  notifications_none: `You're all caught up!`,
  swap: 'Swap',
  update_available: 'Update Available',
  enter_email: 'Enter Email',
  enter_contact_info: 'Enter Contact Information',
  edge_ucation: 'Edge-ucation',
  education: 'Education',
  enter_value: 'Enter Value',

  // RampCreateScene
  trade_region_select_start_steps: 'Start in 4 Easy Steps',
  trade_region_select_step_1: 'Select Your Region for personalized options',
  trade_region_select_step_2: 'Create Your Quote',
  trade_region_select_step_3: 'Choose Payment Method',
  trade_region_select_step_4: 'Fund Your Account',
  trade_buy_unavailable_title: 'Buy Unavailable',
  trade_buy_unavailable_body_2s:
    'Support to buy %1$s with %2$s is not available at this time.',
  trade_sell_unavailable_title: 'Sell Unavailable',
  trade_sell_unavailable_body_1_2s:
    'Support to sell %1$s for %2$s is not available at this time.',
  trade_check_fiat_1s: 'Try checking for quotes in: %1$s.',
  trade_check_fiat_title: 'Verify Fiat Currency',
  trade_check_fiat_best_quote_body_2s:
    'Quotes shown in %1$s. More quotes may be available in: %2$s.',
  trade_create_amount_s: 'Amount %s',
  trade_create_exchange_rate: 'Exchange Rate',
  trade_create_next: 'Next',
  trade_create_max: 'MAX',

  // Currency Labels
  currency_label_AFN: 'Afghani',
  currency_label_ALL: 'Lek',
  currency_label_DZD: 'Algerian Dinar',
  currency_label_USD: 'United States Dollar',
  currency_label_EUR: 'Euro',
  currency_label_AOA: 'Kwanza',
  currency_label_XCD: 'East Caribbean Dollar',
  currency_label_: 'No universal currency',
  currency_label_ARS: 'Argentine Peso',
  currency_label_AMD: 'Armenian Dram',
  currency_label_AWG: 'Aruban Florin',
  currency_label_AUD: 'Australian Dollar',
  currency_label_AZN: 'Azerbaijanian Manat',
  currency_label_BSD: 'Bahamian Dollar',
  currency_label_BHD: 'Bahraini Dinar',
  currency_label_BDT: 'Taka',
  currency_label_BBD: 'Barbados Dollar',
  currency_label_BYN: 'Belarussian Ruble',
  currency_label_BZD: 'Belize Dollar',
  currency_label_XOF: 'CFA Franc BCEAO',
  currency_label_BMD: 'Bermudian Dollar',
  currency_label_BTN: 'Ngultrum',
  currency_label_INR: 'Indian Rupee',
  currency_label_BOB: 'Boliviano',
  currency_label_BOV: 'Mvdol',
  currency_label_BAM: 'Convertible Mark',
  currency_label_BWP: 'Pula',
  currency_label_NOK: 'Norwegian Krone',
  currency_label_BRL: 'Brazilian Real',
  currency_label_BND: 'Brunei Dollar',
  currency_label_BGN: 'Bulgarian Lev',
  currency_label_BIF: 'Burundi Franc',
  currency_label_CVE: 'Cabo Verde Escudo',
  currency_label_KHR: 'Riel',
  currency_label_XAF: 'CFA Franc BEAC',
  currency_label_CAD: 'Canadian Dollar',
  currency_label_KYD: 'Cayman Islands Dollar',
  currency_label_CLF: 'Unidad de Fomento',
  currency_label_CLP: 'Chilean Peso',
  currency_label_CNY: 'Yuan Renminbi',
  currency_label_COP: 'Colombian Peso',
  currency_label_COU: 'Unidad de Valor Real',
  currency_label_KMF: 'Comoro Franc',
  currency_label_CDF: 'Congolese Franc',
  currency_label_NZD: 'New Zealand Dollar',
  currency_label_CRC: 'Costa Rican Colon',
  currency_label_HRK: 'Kuna',
  currency_label_CUC: 'Peso Convertible',
  currency_label_CUP: 'Cuban Peso',
  currency_label_ANG: 'Netherlands Antillean Guilder',
  currency_label_CZK: 'Czech Koruna',
  currency_label_DKK: 'Danish Krone',
  currency_label_DJF: 'Djibouti Franc',
  currency_label_DOP: 'Dominican Peso',
  currency_label_EGP: 'Egyptian Pound',
  currency_label_SVC: 'El Salvador Colon',
  currency_label_ERN: 'Nakfa',
  currency_label_ETB: 'Ethiopian Birr',
  currency_label_FKP: 'Falkland Islands Pound',
  currency_label_FJD: 'Fiji Dollar',
  currency_label_XPF: 'CFP Franc',
  currency_label_GMD: 'Dalasi',
  currency_label_GEL: 'Lari',
  currency_label_GHS: 'Ghana Cedi',
  currency_label_GIP: 'Gibraltar Pound',
  currency_label_GTQ: 'Quetzal',
  currency_label_GBP: 'Pound Sterling',
  currency_label_GNF: 'Guinea Franc',
  currency_label_GYD: 'Guyana Dollar',
  currency_label_HTG: 'Gourde',
  currency_label_HNL: 'Lempira',
  currency_label_HKD: 'Hong Kong Dollar',
  currency_label_HUF: 'Forint',
  currency_label_ISK: 'Iceland Krona',
  currency_label_IDR: 'Rupiah',
  currency_label_XDR: 'SDR (Special Drawing Right)',
  currency_label_IRR: 'Iranian Rial',
  currency_label_IQD: 'Iraqi Dinar',
  currency_label_ILS: 'New Israeli Sheqel',
  currency_label_JMD: 'Jamaican Dollar',
  currency_label_JPY: 'Yen',
  currency_label_JOD: 'Jordanian Dinar',
  currency_label_KZT: 'Tenge',
  currency_label_KES: 'Kenyan Shilling',
  currency_label_KPW: 'North Korean Won',
  currency_label_KRW: 'Won',
  currency_label_KWD: 'Kuwaiti Dinar',
  currency_label_KGS: 'Som',
  currency_label_LAK: 'Kip',
  currency_label_LBP: 'Lebanese Pound',
  currency_label_LSL: 'Loti',
  currency_label_ZAR: 'Rand',
  currency_label_LRD: 'Liberian Dollar',
  currency_label_LYD: 'Libyan Dinar',
  currency_label_CHF: 'Swiss Franc',
  currency_label_MOP: 'Pataca',
  currency_label_MGA: 'Malagasy Ariary',
  currency_label_MWK: 'Kwacha',
  currency_label_MYR: 'Malaysian Ringgit',
  currency_label_MVR: 'Rufiyaa',
  currency_label_MRU: 'Ouguiya',
  currency_label_MUR: 'Mauritius Rupee',
  currency_label_XUA: 'ADB Unit of Account',
  currency_label_MXN: 'Mexican Peso',
  currency_label_MXV: 'Mexican Unidad de Inversion (UDI)',
  currency_label_MDL: 'Moldovan Leu',
  currency_label_MNT: 'Tugrik',
  currency_label_MAD: 'Moroccan Dirham',
  currency_label_MZN: 'Mozambique Metical',
  currency_label_MMK: 'Kyat',
  currency_label_NAD: 'Namibia Dollar',
  currency_label_NPR: 'Nepalese Rupee',
  currency_label_NIO: 'Cordoba Oro',
  currency_label_NGN: 'Naira',
  currency_label_OMR: 'Rial Omani',
  currency_label_PKR: 'Pakistan Rupee',
  currency_label_PAB: 'Balboa',
  currency_label_PGK: 'Kina',
  currency_label_PYG: 'Guarani',
  currency_label_PEN: 'Nuevo Sol',
  currency_label_PHP: 'Philippine Peso',
  currency_label_PLN: 'Zloty',
  currency_label_QAR: 'Qatari Rial',
  currency_label_MKD: 'Denar',
  currency_label_RON: 'Romanian Leu',
  currency_label_RUB: 'Russian Ruble',
  currency_label_RWF: 'Rwanda Franc',
  currency_label_SHP: 'Saint Helena Pound',
  currency_label_WST: 'Tala',
  currency_label_STN: 'Dobra',
  currency_label_SAR: 'Saudi Riyal',
  currency_label_RSD: 'Serbian Dinar',
  currency_label_SCR: 'Seychelles Rupee',
  currency_label_SLL: 'Leone',
  currency_label_SGD: 'Singapore Dollar',
  currency_label_XSU: 'Sucre',
  currency_label_SBD: 'Solomon Islands Dollar',
  currency_label_SOS: 'Somali Shilling',
  currency_label_SSP: 'South Sudanese Pound',
  currency_label_LKR: 'Sri Lanka Rupee',
  currency_label_SDG: 'Sudanese Pound',
  currency_label_SRD: 'Surinam Dollar',
  currency_label_SZL: 'Lilangeni',
  currency_label_SEK: 'Swedish Krona',
  currency_label_CHE: 'WIR Euro',
  currency_label_CHW: 'WIR Franc',
  currency_label_SYP: 'Syrian Pound',
  currency_label_TWD: 'New Taiwan Dollar',
  currency_label_TJS: 'Somoni',
  currency_label_TZS: 'Tanzanian Shilling',
  currency_label_THB: 'Baht',
  currency_label_TOP: `Pa'anga`,
  currency_label_TTD: 'Trinidad and Tobago Dollar',
  currency_label_TND: 'Tunisian Dinar',
  currency_label_TRY: 'Turkish Lira',
  currency_label_TMT: 'Turkmenistan New Manat',
  currency_label_UGX: 'Uganda Shilling',
  currency_label_UAH: 'Hryvnia',
  currency_label_AED: 'UAE Dirham',
  currency_label_USN: 'United States Dollar (Next day)',
  currency_label_UYI: 'Uruguay Peso en Unidades Indexadas (URUIURUI)',
  currency_label_UYU: 'Peso Uruguayo',
  currency_label_UZS: 'Uzbekistan Sum',
  currency_label_VUV: 'Vatu',
  currency_label_VEF: 'Bolivar',
  currency_label_VND: 'Dong',
  currency_label_YER: 'Yemeni Rial',
  currency_label_ZMW: 'Zambian Kwacha',
  currency_label_ZWL: 'Zimbabwe Dollar',

  // Getting Started Scene
  getting_started_already_have_an_account: 'Already have an account? ',
  getting_started_sign_in: 'Sign in',
  getting_started_slide_1_footnote: `Users can access seed phrases within the app at their discretion.`,
  getting_started_slide_1_message: `Say goodbye to writing down insecure backups on paper. With client-side encryption, automatic account backup and 2FA, Edge simplifies self-custody for everyone.`,
  getting_started_slide_1_title: `We've Got You\n*Covered*`,
  getting_started_slide_2_message: `Edge has zero access to user funds, which means no account freezes or asset forfeiture. Buy, sell, and trade with peace of mind.`,
  getting_started_slide_2_title: `They're Your Assets\nYou're in *Control*`,
  getting_started_slide_3_message: `Edge holds none of your personal information, not even an email address or phone number. We do not track blockchain transactions in your account and we're open source to prove it.`,
  getting_started_slide_3_title: `Your Privacy is\nOur *Priority*`,
  getting_started_slide_4_message: `Reach our support team, made up of real humans, by live phone call, live chat, and email every day of the week.`,
  getting_started_slide_4_title: `*Help* Is Here If\nYou Need It`,
  getting_started_welcome_message: `Edge is the open source tool you need\nto invest, secure, and put your crypto in action.`,
  getting_started_welcome_prompt: `Swipe to Learn More`,
  getting_started_welcome_title: `Welcome to\nFinancial *Freedom*`,

  account_sign_up: 'Sign Up',
  account_get_started: 'Get Started',

  // Accessibility Hints
  app_logo_hint: 'App logo',
  check_icon_hint: 'Confirmed',
  close_control_panel_hint: 'Close control panel',
  close_hint: 'Close',
  create_wallet_hint: 'Create Wallet %s',
  edit_icon_hint: 'Edit',
  import_key_icon_hint: 'Import Key',
  modal_close_hint: 'Close modal',
  off_hint: 'Off',
  on_hint: 'On',
  sort_wallets_hint: 'Sort Wallets',
  spinner_hint: 'Loading',
  toggle_button_hint: 'Toggle',

  // Accessibility Labels
  wallet_settings_label: 'Wallet settings',
  wallet_settings_server_settings: 'Server Settings',
  wallet_setting_backend_option_full_node: 'Full Node',
  wallet_setting_backend_option_lws: 'LWS',
  wallet_settings_title: 'Wallet Settings',
  wallet_settings_wallet_name: 'Wallet Name',

  // Reward Card
  rewards_card_error_retrieving_cards:
    'Error retrieving Visa cards. Please try again later.',
  rewards_card_error_authenticate:
    'Error authenticating with Visa® Card program. Please try again later.',
  rewards_card_error_timeout_loading:
    'Timeout error loading Visa®  Card program. Please try again later.',
  rewards_card_call_to_action: `Buy Prepaid Visa® Cards`,
  rewards_card_purchase_disclaimer:
    'Card purchase successful!\n\nNote that newly purchased cards take a few seconds to become available. \n\nCards purchased with Bitcoin require 1 confirmation and could take 10-30 minutes to become available.',
  rewards_card_loading: 'Loading your Visa® Cards...',
  rewards_card_add_new_input_amount_title: `Buy Visa® Card`,
  rewards_card_welcome_intro: `Purchase Visa® prepaid cards that can be used at millions of merchants in the U.S. Cards can be purchased up to $1,000 in value, with a daily limit of $10,000.`,
  rewards_card_dashboard_title: `Visa® Card Program`,
  rewards_card_delete_modal_message: `Are you sure you want to delete this Visa® Card?`,
  rewards_card_terms_of_use_message: `Review Terms of Use:\n\nI understand that virtual cards via this program can only be purchased by United States based users.\n\nI understand that purchased cards are not eligible for refunds.`,

  buy_new_card_button: `Buy New Card`,
  card_amount_max_error_message_s: `Maximum card purchase amount is $%s`,
  card_amount_min_error_message_s: `Minimum card purchase amount is $%s`,
  card_amount_max_error_message_1s: 'Maximum card purchase amount is %1$s',
  card_amount_min_error_message_1s: 'Minimum card purchase amount is %1$s',
  delete_card_confirmation_title: 'Delete Card?',
  getting_payment_invoice_message: 'Getting payment invoice',
  learn_more_button: `Learn More`,
  missing_provider_payment_address_message: `Missing payment address from provider`,
  no_active_cards_message: 'You have no active cards.',
  purchase_asset_label: `Purchase Asset`,
  purchase_date_label: `Purchase Date`,
  purchase_price_label: `Purchase Price`,
  select_wallet_to_purchase_card_title: `Select wallet to use to purchase card`,

  unknown_error_occurred_fragment: 'Unknown error occurred',
  no_scan_results_message: 'No scan results',
  scan_parsing_link: 'Parsing link...',

  auto_log_off_failed_message_s: 'Failed to auto-logoff: %s',
  contacts_load_failed_message_s: 'Failed to load contacts: %s',

  title_duress_mode: 'Duress Mode',
  enable_duress_mode: 'Enable Duress Mode',
  disable_duress_mode: 'Disable Duress Mode',
  change_duress_pin: 'Change Duress PIN',
  duress_mode_set_pin_success: `Duress PIN set successfully.`,
  enable_duress_mode_description1: `Your discreet safety net for high-risk situations.\n\nDuress Mode lets you PIN-login to a decoy account that immediately becomes accessible if you ever feel threatened.`,
  duress_mode_no_accounts_message: `You have no other accounts on this device. Please create an account to use as your duress account.`,
  select_duress_account: 'Select Duress Account',
  how_duress_mode_works: 'How Duress Mode Works',
  how_duress_mode_works_description_md1: `1. In an emergency, enter your duress PIN instead of your regular PIN\n2. Only your pre-selected duress wallets remain visible and accessible\n3. Transactions are real \u2010 interact normally with this decoy account`,
  how_duress_mode_return_to_normal_title: `How to Return to Normal`,
  how_duress_mode_return_to_normal_description_md1: `1. Log out of the duress account\n2. Enter your original PIN at the login screen`,
  how_duress_mode_add_funds_to_account_title: `How to Add Funds to Your Duress Account`,
  how_duress_mode_add_funds_to_account_description_md1: `Funds should be added to your duress account to make it appear legitimate under a duress situation. Only funds in your duress account will be exposed.\n1. Log in with Duress Mode.\n2. Create a wallet.\n3. Tap **Receive** to view your QR code or address to receive funds directly.\n4. You can also fund Duress wallet(s) while in Normal Mode.\n\n\u26A0\uFE0F Duress Mode transactions are real and irreversible. Never store meaningful funds here.`,
  how_duress_mode_when_to_use_title: `When to Use Duress Mode`,
  how_duress_mode_when_to_use_description_md: `1. Physical coercion to access your device\n2. Forced transaction demands under surveillance\n3. High-risk travel or regulatory environments\nPro Tip: Practice activating Duress Mode twice yearly to build muscle memory.`,
  duress_mode_set_pin_message: `Enter your duress PIN for your account.\n\nThis PIN will activate Duress Mode when entered at login.`,
  duress_mode_pin_match_rule_message: `PIN must be different from your account's PIN.`,

  // #region Ramp Scenes
  // Ramp KYC Pending
  ramp_kyc_pending_title: 'KYC Verification',
  ramp_kyc_incomplete_message:
    'KYC status is incomplete. Please complete the KYC process.',
  ramp_kyc_pending_message:
    'KYC status pending. Please wait while we verify your information.',
  ramp_kyc_approved_message: 'KYC verification was completed.',
  ramp_kyc_timeout_message:
    'Verification is taking longer than expected. Please check back later.',
  ramp_kyc_error_title: 'Verification Error',
  ramp_kyc_not_approved:
    'KYC verification was not completed. Please try again.',
  ramp_kyc_rejected: 'KYC verification was rejected. Please contact support.',
  ramp_kyc_additional_info_required:
    'Additional information is required for KYC verification.',
  ramp_kyc_unknown_status: 'Unknown verification status.',
  ramp_kyc_complete_button: 'Complete KYC',
  ramp_signup_failed_title: 'Failed to Sign Up',
  ramp_signup_failed_account_existsmessage:
    'An account already exists using this email address. Please contact support to recover your account.',

  // Ramp OTP Verification
  ramp_otp_verification_title: 'Email Verification',
  ramp_otp_verification_message:
    'An account with this email already exists. Please enter the verification code sent to your email to continue.',
  ramp_otp_input_label: '6-digit code',
  ramp_otp_invalid_code: 'Invalid or expired verification code.',

  ramp_plugin_authenticating_with_s: 'Authenticating with %s. Please wait.',
  ramp_plugin_kyc_title: 'KYC Information',

  // Ramp Bank Details
  ramp_bank_details_title: 'Bank Account Details',
  ramp_bank_details_error_title: 'Submission Error',
  ramp_bank_name_placeholder: 'Bank Name',
  ramp_account_nickname_placeholder: 'Account Nickname',
  ramp_account_nickname_default_2s: "%1$s %2$s's Bank Account",
  ramp_account_number_placeholder: 'Account Number',
  ramp_routing_number_placeholder: 'Routing Number',
  ramp_account_number_error_min_length_1s:
    'Account number must be at least %1$s digits',
  ramp_routing_number_error_length_1s:
    'Routing number must be exactly %1$s digits',
  string_submit: 'Submit',

  // Ramp Bank Routing Details
  ramp_bank_routing_title: 'Send Bank Transfer',
  ramp_bank_routing_instructions:
    'Please send the exact amount shown below to the following bank account.',
  ramp_send_amount_label: 'Amount to Send',
  ramp_bank_details_section_title: 'Bank Details',
  ramp_bank_name_label: 'Bank Name',
  ramp_account_number_label: 'Account Number',
  ramp_routing_number_label: 'Routing Number',
  ramp_bank_routing_warning:
    'Please ensure all details are correct before making the transfer.',
  // #endregion

  // Home screen long-press shortcuts (expo-quick-actions)
  shortcut_do_not_uninstall_title: '⚠️ Save 2FA First!',
  shortcut_do_not_uninstall_subtitle: 'Login requires 2FA & credentials!',
  shortcut_contact_support_title: 'Contact Support',
  shortcut_contact_support_subtitle: 'Get help from our support team',

  unknown_error_message: 'An unknown error occurred.',

  // Wallet sharing
  send_view_only_warning:
    'This wallet was shared as view only, so it cannot send funds.',
  view_only_wallet_error:
    'This wallet was shared as view only, so it cannot do this.',
  wallet_share_button_hint: 'Share Wallets',
  wallet_share_as_title: 'Share wallets as',
  wallet_share_send_title: 'Share your wallets',
  wallet_share_send_subtitle: 'Share your wallets with another device',
  wallet_share_get_title: 'Receive shared wallets',
  wallet_share_get_subtitle: 'Receive shared wallets from another device',
  wallet_share_scan_title: 'Scan QR code of recipient account',
  wallet_share_scan_text_title: 'Enter share link',
  wallet_share_scan_text_hint: 'Share link',
  wallet_share_invalid_link: 'That is not a wallet sharing link',
  wallet_share_select_title: 'Select wallets to share',
  wallet_share_mode_title:
    'Select which wallets to share with Spending Ability',
  wallet_share_mode_subtitle:
    'Wallets shared with spending toggled off will still allow recipient to view all transactions and edit transaction metadata.',
  wallet_share_mode_spend_only_title: 'Spend access required',
  wallet_share_mode_spend_only_message:
    'This asset cannot be shared as a view-only wallet to the recipient. Granting full access to spend is required to share this wallet.',
  wallet_share_mode_view_only_source_1s:
    '%1$s was received view-only and cannot grant spend access',
  wallet_share_confirm_title: 'Confirm wallet sharing',
  wallet_share_mode_view_only: 'View only',
  // %1$s is a count of tokens not listed:
  wallet_share_tokens_more_1s: '+%1$s more',
  wallet_share_mode_spend: 'Spend',
  wallet_share_confirm_warning_title: 'Sharing cannot be undone',
  wallet_share_confirm_warning_body:
    'Granting spend access will allow full spending ability to the recipient account of the shared wallets. Access to shared wallets cannot be revoked.',
  wallet_share_confirm_warning_body_view_only:
    'The recipient account will be able to see balances and transaction history of the shared wallets. Access to shared wallets cannot be revoked.',
  wallet_share_confirm_slide: 'Slide to share',
  wallet_share_receive_title: 'Receive Wallets',
  wallet_share_receive_instructions:
    'Have the sharing device scan this QR code',
  wallet_share_receive_waiting: 'Receiving shared wallets…',
  wallet_share_received_title:
    'You have received access to the following wallets',
  wallet_share_shared_title: 'You have shared access to the following wallets',
  // The names of currencies follow this title:
  wallet_share_not_opened_title: 'These wallets could not be opened',
  wallet_share_error_closed: 'This request is no longer open',
  wallet_share_error_not_found: 'This share link has expired',
  wallet_share_error_too_large: 'Too many wallets to share at once',
  wallet_share_accept_title: 'Accept shared wallets',
  wallet_share_accept_body:
    'Another account is offering to share wallets with you. The wallets will be added to this account.',
  wallet_share_accept_button: 'Accept',

  // Wallet sharing: nickname
  wallet_share_nickname_title: 'Choose a nickname to use when sharing wallets',
  wallet_share_nickname_hint: 'Nickname',
  // %1$s is this user's own nickname:
  wallet_share_receive_title_1s: 'Receive wallets as %1$s',
  // %1$s is the other party's nickname, here and in the texts below:
  wallet_share_select_title_1s: 'Select wallets to share with %1$s',
  wallet_share_confirm_title_1s: 'Confirm wallet sharing with %1$s',
  wallet_share_received_title_1s:
    'You have received access to the following wallets from %1$s',
  wallet_share_shared_title_1s:
    'You have shared access to the following wallets with %1$s',

  // Wallet sharing: history
  wallet_share_status_shared: 'Shared',
  wallet_share_history_title: 'Wallet sharing history',
  // %1$s is the other party's nickname:
  wallet_share_history_shared_with_1s: 'Shared with %1$s',
  wallet_share_history_shared_by_1s: 'Shared by %1$s',
  // Takes the place of the nickname of a party that gave none:
  wallet_share_unnamed_party: 'Someone',

  // Wallet sharing: a request for one type of wallet
  // %1$s is the other party's nickname:
  wallet_share_connect_title_1s: 'Connecting to %1$s',
  wallet_share_connect_title: 'Connecting',
  wallet_share_connect_waiting: 'Asking what to share…',
  wallet_share_connect_no_answer: 'The other device is not answering.',
  wallet_share_connect_retry: 'Try again',
  // %1$s is the app's name:
  wallet_share_connect_unsupported_1s:
    'This version of %1$s does not support this kind of wallet.',
  // In these, %1$s is a currency, such as "Ethereum":
  wallet_share_select_create_1s: 'Create a new %1$s wallet',
  wallet_share_select_empty_1s: 'You have no %1$s wallets to share.',

  // Wallet sharing: storage wallets, which hold data instead of funds
  storage_type_secrets_vault_title: 'Secrets vault',
  // These go in the middle of a sentence:
  storage_type_secrets_vault_one: 'secrets vault',
  storage_type_secrets_vault_many: 'secrets vaults',
  // A type this app has no name for, in quotes:
  storage_type_unknown_1s: '"%1$s"',
  // In these, %1$s is the other party's nickname, and %2$s is the type of
  // wallet, such as "secrets vaults":
  storage_share_select_title_2s: 'Share %2$s with %1$s',
  // In these, %1$s is the type of wallet:
  storage_share_select_title_1s: 'Share %1$s',
  storage_share_create_1s: 'Create a new %1$s',
  storage_share_create_button: 'Create',
  storage_share_name_hint: 'Name',
  storage_share_name_empty: 'Enter a name',
  storage_share_name_used: 'This name is already in the list',
  storage_share_new: 'New',
  storage_share_new_date: 'Created when you share',
  storage_share_full_access: 'Full access',
  // %1$s is the other party's nickname:
  storage_share_warning_1s:
    '%1$s will be able to read and change everything in these.',
  storage_share_warning:
    'The other device will be able to read and change everything in these.'
} as const

export default strings
