#!/usr/bin/env python3
"""Build the "Passbook SMS" iOS Shortcut and sign it so anyone can import it.

    python3 tools/build_shortcut.py          # writes shortcuts/Passbook-SMS.shortcut

What the Shortcut does (run by ONE Message automation that fires on every SMS):
  1. Asks on import for (a) your Passbook web address and (b) your SMS-only banks.
  2. Joins the sender and the message text and checks them with one pattern:
     - the sender/text mentions one of YOUR banks, and
     - it looks like a transaction (debited / credited / spent / sent / paid ...), and
     - it is not an OTP.
  3. Only if all three hold: opens  <your address>#sms=<message, URL-encoded>  in Safari.
     The text sits after the '#', so it never reaches any server.

Signing uses macOS's own `shortcuts sign --mode anyone` (needs a Mac signed in to iCloud).
"""
import plistlib
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'shortcuts'
UNSIGNED = OUT_DIR / 'Passbook-SMS.unsigned.shortcut'
SIGNED = OUT_DIR / 'Passbook-SMS.shortcut'

OBJ = '\ufffc'  # placeholder character Shortcuts uses for an inserted variable

# Default bank list: sender short codes + names. Edited by the user on import.
DEFAULT_BANKS = 'HDFCBK|ICICIB|ICICIT|SBIINB|SBIUPI|ATMSBI|AXISBK|KOTAKB|HDFC Bank|ICICI Bank|SBI|Axis Bank|Kotak'
DEFAULT_URL = 'https://YOUR-NAME.github.io/pf-mobile/'
TXN_WORDS = 'debit|credit|spent|sent|paid|withdraw|purchase|txn|transaction'
NOT_WORDS = 'OTP|one.time.password|verification code'


def uid():
    return str(uuid.uuid4()).upper()


def out(action_uuid, name):
    return {'Type': 'ActionOutput', 'OutputUUID': action_uuid, 'OutputName': name}


def shortcut_input(prop=None):
    a = {'Type': 'ExtensionInput'}
    if prop:
        a['Aggrandizements'] = [{'Type': 'WFPropertyVariableAggrandizement', 'PropertyName': prop}]
    return a


def tokens(*parts):
    """Build a WFTextTokenString from plain strings and attachment dicts."""
    s, attach = '', {}
    for p in parts:
        if isinstance(p, str):
            s += p
        else:
            attach[f'{{{len(s)}, 1}}'] = p
            s += OBJ
    return {'Value': {'string': s, 'attachmentsByRange': attach}, 'WFSerializationType': 'WFTextTokenString'}


def var(attachment):
    return {'Value': attachment, 'WFSerializationType': 'WFTextTokenAttachment'}


def action(ident, **params):
    return {'WFWorkflowActionIdentifier': ident, 'WFWorkflowActionParameters': params}


def build():
    u_url, u_banks, u_all, u_pat, u_match, u_enc, u_link = (uid() for _ in range(7))
    group = uid()
    actions = [
        # 0: your app address (import question)
        action('is.workflow.actions.gettext', UUID=u_url, CustomOutputName='Passbook address',
               WFTextActionText=DEFAULT_URL),
        # 1: your SMS-only banks (import question)
        action('is.workflow.actions.gettext', UUID=u_banks, CustomOutputName='My SMS banks',
               WFTextActionText=DEFAULT_BANKS),
        # 2: sender + message text
        action('is.workflow.actions.gettext', UUID=u_all, CustomOutputName='Sender and message',
               WFTextActionText=tokens(shortcut_input('Sender'), '\n', shortcut_input())),
        # 3: the filter pattern: one of my banks AND a transaction word AND not an OTP
        action('is.workflow.actions.gettext', UUID=u_pat, CustomOutputName='Filter',
               WFTextActionText=tokens('(?is)^(?=.*(', out(u_banks, 'My SMS banks'),
                                       f'))(?=.*({TXN_WORDS}))(?!.*({NOT_WORDS}))')),
        # 4: match
        action('is.workflow.actions.text.match', UUID=u_match,
               WFMatchTextPattern=tokens(out(u_pat, 'Filter')),
               text=tokens(out(u_all, 'Sender and message')),
               WFMatchTextCaseSensitive=False),
        # 5: if it matched
        action('is.workflow.actions.conditional', GroupingIdentifier=group, WFControlFlowMode=0,
               WFCondition=100, WFInput={'Type': 'Variable', 'Variable': var(out(u_match, 'Matches'))}),
        # 6: URL-encode the message text
        action('is.workflow.actions.urlencode', UUID=u_enc, WFEncodeMode='Encode',
               WFInput=tokens(shortcut_input())),
        # 7: address#sms=encoded
        action('is.workflow.actions.gettext', UUID=u_link, CustomOutputName='Passbook link',
               WFTextActionText=tokens(out(u_url, 'Passbook address'), '#sms=', out(u_enc, 'URL Encoded Text'))),
        # 8: open it in Safari
        action('is.workflow.actions.openurl', WFInput=tokens(out(u_link, 'Passbook link')), Show=True),
        # 9: end if
        action('is.workflow.actions.conditional', GroupingIdentifier=group, WFControlFlowMode=2),
    ]
    return {
        'WFWorkflowClientVersion': '2302.0.4',
        'WFWorkflowMinimumClientVersion': 900,
        'WFWorkflowMinimumClientVersionString': '900',
        'WFWorkflowIcon': {'WFWorkflowIconStartColor': 463140863, 'WFWorkflowIconGlyphNumber': 59511},
        'WFWorkflowTypes': [],
        'WFWorkflowHasShortcutInputVariables': True,
        'WFWorkflowInputContentItemClasses': ['WFStringContentItem', 'WFGenericFileContentItem'],
        'WFWorkflowOutputContentItemClasses': [],
        'WFWorkflowHasOutputFallback': False,
        'WFWorkflowNoInputBehavior': {'Name': 'WFWorkflowNoInputBehaviorDoNothing', 'Parameters': {}},
        'WFWorkflowImportQuestions': [
            {'ActionIndex': 0, 'Category': 'Parameter', 'ParameterKey': 'WFTextActionText',
             'DefaultValue': DEFAULT_URL,
             'Text': 'Your Passbook web address (shown in Passbook under More, Bank SMS automation).'},
            {'ActionIndex': 1, 'Category': 'Parameter', 'ParameterKey': 'WFTextActionText',
             'DefaultValue': DEFAULT_BANKS,
             'Text': 'Banks that only send SMS (not email), separated by |. Sender codes like HDFCBK or names like Kotak both work.'},
        ],
        'WFWorkflowActions': actions,
    }


def main():
    OUT_DIR.mkdir(exist_ok=True)
    with UNSIGNED.open('wb') as f:
        plistlib.dump(build(), f, fmt=plistlib.FMT_BINARY)
    r = subprocess.run(['shortcuts', 'sign', '--mode', 'anyone', '--input', str(UNSIGNED), '--output', str(SIGNED)],
                       capture_output=True, text=True)
    if r.returncode != 0 or not SIGNED.exists():
        sys.exit(f'signing failed: {r.stderr.strip() or r.stdout.strip()}')
    UNSIGNED.unlink()
    print(f'wrote {SIGNED.relative_to(ROOT)} ({SIGNED.stat().st_size} bytes)')


if __name__ == '__main__':
    main()
