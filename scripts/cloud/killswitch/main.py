import base64
import json
import os

import functions_framework
from googleapiclient import discovery

TARGET_PROJECT_ID = os.environ["TARGET_PROJECT_ID"]


@functions_framework.cloud_event
def stop_billing(cloud_event):
    raw_data = cloud_event.data["message"]["data"]
    payload = json.loads(base64.b64decode(raw_data).decode("utf-8"))

    cost = float(payload.get("costAmount", 0))
    budget = float(payload.get("budgetAmount", 0))
    print(f"Budget alert ricevuto: cost={cost}, budget={budget}, project={TARGET_PROJECT_ID}")

    if budget <= 0 or cost < budget:
        print("Soglia non raggiunta, nessuna azione.")
        return

    if payload.get("dryRun"):
        print("DRY RUN: billing non disabilitato.")
        return

    billing = discovery.build("cloudbilling", "v1", cache_discovery=False)
    name = f"projects/{TARGET_PROJECT_ID}"
    info = billing.projects().getBillingInfo(name=name).execute()

    if info.get("billingEnabled"):
        billing.projects().updateBillingInfo(
            name=name,
            body={"billingAccountName": ""},
        ).execute()
        print("BILLING DISABILITATO")
    else:
        print("Billing già disabilitato.")
