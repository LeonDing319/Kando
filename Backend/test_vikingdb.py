import os
from dotenv import load_dotenv
from vikingdb import IAM
from vikingdb.vector import SearchByRandomRequest, VikingDB

load_dotenv()

auth = IAM(
    ak=os.environ["VIKINGDB_AK"],
    sk=os.environ["VIKINGDB_SK"],
)
client = VikingDB(
    host=os.environ["VIKINGDB_HOST"],
    region=os.environ["VIKINGDB_REGION"],
    auth=auth,
    scheme="https",
    timeout=30,
)
index_client = client.index(
    collection_name=os.environ["VIKINGDB_COLLECTION"],
    index_name=os.environ["VIKINGDB_INDEX"],
)

print(f"Host: {os.environ['VIKINGDB_HOST']}")
print(f"Collection: {os.environ['VIKINGDB_COLLECTION']}")
print(f"Index: {os.environ['VIKINGDB_INDEX']}")
print()

response = index_client.search_by_random(SearchByRandomRequest(limit=1))
hits = len(response.result.data) if response.result and response.result.data else 0
print(f"request_id: {response.request_id}")
print(f"hits: {hits}")
print(f"OK" if response.request_id else "FAIL")
