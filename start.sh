#!/bin/sh
pip install --no-cache-dir flask docker

pip install flask flask-cors requests -q
python /app/app.py
