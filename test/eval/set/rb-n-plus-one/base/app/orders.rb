class Orders
  def total(ids)
    orders = Order.where(id: ids).includes(:items)
    orders.sum { |o| o.items.size }
  end
end
