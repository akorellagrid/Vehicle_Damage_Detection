import os
import sys

from dotenv import load_dotenv
from sendgrid import SendGridAPIClient #type: ignore
from sendgrid.helpers.mail import Mail #type: ignore

load_dotenv()

SENDGRID_API_KEY = os.environ.get("SENDGRID_API_KEY", "")
FROM_EMAIL = os.environ.get("SENDGRID_FROM_EMAIL", "")

if not SENDGRID_API_KEY or not FROM_EMAIL:
    sys.exit("Set SENDGRID_API_KEY and SENDGRID_FROM_EMAIL in .env before running this.")

if len(sys.argv) != 2:
    sys.exit("Usage: python backend/test_sendgrid.py <recipient-email>")

message = Mail(
    from_email=FROM_EMAIL,
    to_emails=sys.argv[1],
    subject="Sending with Twilio SendGrid is Fun",
    html_content="<strong>and easy to do anywhere, even with Python</strong>",
)

try:
    sg = SendGridAPIClient(SENDGRID_API_KEY)
    response = sg.send(message)
    print("Status code:", response.status_code)
    print("Body:", response.body)
    print("Headers:", response.headers)
except Exception as e:
    # sendgrid raises an HTTP error with .body / .status_code on the exception
    body = getattr(e, "body", None) or getattr(e, "message", str(e))
    print("Error:", body)
